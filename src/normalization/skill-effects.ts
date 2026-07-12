import type {
  EffectSelfInclusion,
  EffectTarget,
  HullCode,
  InferredEffect,
  SkillParameter,
  StatCode,
} from "./schemas.ts";

/**
 * A conservative, high-confidence extractor for ONE effect class: a stat buff
 * applied to a recipient this layer can name — this ship, the whole fleet, or
 * the fleet narrowed to hull types.
 *
 * These effects are INFERRED FROM ENGLISH PROSE. They are not structured game
 * data. The audit (docs/skill-data-audit.md) established that no local source
 * carries structured skill effects at all, so the only way to know that
 * "$1" is a firepower buff is to read the sentence — and reading sentences is
 * fallible. Everything here is therefore built to REJECT rather than guess:
 *
 *   - magnitude is never parsed from text; an effect only ever POINTS at an
 *     existing normalized `parameters[i]` by index,
 *   - a recipient must be stated outright; it is never inferred from the
 *     absence of another recipient,
 *   - a single unrecognized word in the stat phrase rejects the whole candidate,
 *   - anything qualified, scoped, negated or vague is rejected.
 *
 * Coverage is deliberately incomplete. The absence of an inferred effect means
 * "this extractor was not confident", NEVER "this skill has no buff".
 *
 * REJECTED IS NOT FORGOTTEN. Every candidate clause this module scans is handed
 * back in `clauses`, accepted or not, with the full diagnostics needed to say
 * WHY. `skill-effect-ledger.ts` turns that into a durable coverage ledger in
 * which every clause is accounted for. Nothing is dropped on the floor.
 */

/* ---------------------------------------------------------------------------
 * Canonical stat vocabulary.
 * ------------------------------------------------------------------------- */

/**
 * Every phrase, lowercased, that maps to a canonical stat code.
 *
 * Codes match the project's existing convention (`ship.baseStats` keys), which
 * is why accuracy is `hit`, not `acc`. Two codes have NO `baseStats`
 * counterpart — `crit_rate` and `crit_damage` are real, frequently buffed
 * quantities in the prose but are not ship base stats; they are included
 * because the data supports them, and flagged here so no consumer assumes a
 * `baseStats` lookup will resolve them.
 *
 * Matching is EXACT on the whole phrase. "Main Gun Crit Rate" is deliberately
 * absent: it is scoped to one weapon, which this layer does not model.
 */
const STAT_PHRASES: ReadonlyArray<readonly [string, StatCode]> = [
  ["fp", "fp"],
  ["firepower", "fp"],
  ["trp", "trp"],
  ["torpedo", "trp"],
  ["avi", "avi"],
  ["aviation", "avi"],
  ["aa", "aa"],
  ["anti-air", "aa"],
  ["rld", "rld"],
  ["reload", "rld"],
  ["eva", "eva"],
  ["evasion", "eva"],
  ["evasion rate", "eva"],
  ["acc", "hit"],
  ["accuracy", "hit"],
  ["hit", "hit"],
  ["asw", "asw"],
  ["anti-submarine warfare", "asw"],
  ["spd", "spd"],
  ["speed", "spd"],
  ["hp", "hp"],
  ["health", "hp"],
  ["crit rate", "crit_rate"],
  ["critical rate", "crit_rate"],
  ["crit dmg", "crit_damage"],
  ["crit damage", "crit_damage"],
  ["critical damage", "crit_damage"],
];

const STAT_LOOKUP: ReadonlyMap<string, StatCode> = new Map(STAT_PHRASES);

/** Exposed for the audit and the documentation, so the two cannot drift. */
export function statVocabulary(): ReadonlyArray<readonly [string, StatCode]> {
  return STAT_PHRASES;
}

/**
 * Words the project refuses to treat as a stat, however often they appear.
 *
 * "DMG dealt" is the single most common self-buff phrase after the real stats
 * (76 clauses), and it is exactly the kind of term that must NOT become a stat:
 * it is an outcome, not a ship attribute, and mapping it to `fp` would be an
 * invention.
 */
const VAGUE_TERMS: readonly string[] = [
  "damage",
  "dmg",
  "damage dealt",
  "dmg dealt",
  "damage taken",
  "dmg taken",
  "offense",
  "performance",
  "combat effectiveness",
  "efficiency",
];

export function isVagueTerm(token: string): boolean {
  return VAGUE_TERMS.some((term) => token === term || token.startsWith(`${term} `));
}

/** True when a token names a known stat but wears a qualifier ("torpedo CRIT rate"). */
function mentionsKnownStat(token: string): boolean {
  return STAT_PHRASES.some(([phrase]) => token.includes(phrase));
}

/* ---------------------------------------------------------------------------
 * Rejections.
 * ------------------------------------------------------------------------- */

export type RejectionReason =
  | "non-self-target"
  | "target-ambiguous"
  // ---- group targets ----
  | "target-hull-unrecognized"
  | "target-hull-ambiguous"
  | "target-faction-unsupported"
  | "target-position-unsupported"
  | "target-named-ship-unsupported"
  | "target-group-ambiguous"
  // ---- clause shapes this extractor does not read ----
  | "shape-not-extracted"
  | "stat-unrecognized"
  | "unsupported-pattern"
  | "parameter-missing"
  | "parameter-unreferenced"
  | "parameter-nonnumeric"
  | "binding-ambiguous"
  | "negative-modifier";

export interface RejectedCandidate {
  readonly reason: RejectionReason;
  /** The exact clause span that was considered. */
  readonly evidence: string;
  /** The placeholder the clause bound to, when one was found. */
  readonly parameterIndex: number | null;
}

/**
 * The grammatical shape of a candidate clause.
 *
 * Only `prefix` is EXTRACTED. The other two are recognized, counted and
 * deferred — never silently skipped, which is what they were before the ledger
 * existed.
 *
 *   prefix   "increases this ship's FP by $1"
 *   chained  "increases this ship's AA by $2 AND RLD BY $1"   <- the tail
 *   postfix  "her FP and ACC increases by $3"
 */
export type ClauseShape = "prefix" | "chained" | "postfix";

/** How the clause's `$N` placeholder resolved against normalized parameters. */
export type ParameterState = "usable" | "missing" | "unreferenced" | "nonnumeric";

/**
 * ONE candidate clause, and what became of it.
 *
 * Clauses and effects are DIFFERENT counting units and must never share a
 * counter: "increases this ship's FP, TRP, and RLD by $2" is ONE clause that
 * emits THREE effects. Every rejection reason is a decision about a whole
 * CLAUSE, never about a single stat.
 *
 * The diagnostic fields are computed for EVERY clause, accepted or not, and
 * INDEPENDENTLY of one another. `reason` reports the first gate that failed;
 * the diagnostics report every gate. The ledger needs the latter — a clause can
 * be blocked by its recipient AND its stat phrase at once, and reporting only
 * the first would understate what a future extractor has to handle.
 */
export interface CandidateClause {
  readonly evidence: string;
  readonly parameterIndex: number;
  /**
   * How many stat tokens the clause's phrase splits into, syntactically. Counted
   * for EVERY candidate — accepted or not — so the two units reconcile.
   */
  readonly statTokenCount: number;
  readonly accepted: boolean;
  readonly reason: RejectionReason | null;
  /** Effects this clause actually emitted, after duplicate suppression. */
  readonly emitted: number;
  /** Which recipient the clause resolved to, or null if it never resolved one. */
  readonly targetKind: EffectTarget["kind"] | null;

  /* -- diagnostics, for the coverage ledger -- */
  readonly shape: ClauseShape;
  /** The recipient phrase as written, before classification. */
  readonly targetPhrase: string;
  /** The stat phrase as written, once the recipient has been stripped off. */
  readonly statPhrase: string;
  /** Canonical stats, when EVERY token resolved. Null when any token did not. */
  readonly stats: readonly StatCode[] | null;
  /** The tokens that did not resolve to a canonical stat. */
  readonly unresolvedStatTokens: readonly string[];
  readonly negated: boolean;
  /** The clause binds more than one magnitude, so `$N` is not certainly ours. */
  readonly multiBinding: boolean;
  readonly parameterState: ParameterState;
  /** Accepted, but emitted nothing because an identical effect already existed. */
  readonly duplicateSuppressed: boolean;
}

export interface ExtractionResult {
  readonly effects: InferredEffect[];
  readonly rejected: RejectedCandidate[];
  /** Every candidate clause, in source order. The audit counts from this. */
  readonly clauses: CandidateClause[];
}

/* ---------------------------------------------------------------------------
 * Text preparation.
 * ------------------------------------------------------------------------- */

/**
 * MrLar descriptions embed `{game claim|corrective note}` annotations. The note
 * is editorial commentary, not game text, and a clause must never be matched
 * across the `|`. Flattening to the CLAIM is the only text surgery this module
 * performs, and it is why `evidence` is a stable span of the flattened text
 * rather than a byte range of the raw string.
 */
export function flattenAnnotations(description: string): string {
  return description.replace(/\{([^{}|]*)\|[^{}]*\}/g, "$1");
}

/**
 * Markers that state the subject IS this ship. Nothing else counts.
 *
 * `its own` / `her own` / `his own` are DELIBERATELY ABSENT. Their antecedent is
 * anaphoric and, in this corpus, is essentially never the ship: every real
 * occurrence belongs to a SUMMON or an annotation —
 *
 *   "the alien plant friend ... attacks enemies using ITS OWN equipment"   (111070)
 *   "the Bloody Shadow acts independently and attacks using ITS OWN weapons" (801810)
 *   "{... |The game incorrectly states she reduces HER OWN SPD.}"           (14950)
 *
 * Resolving which noun a pronoun points at is a general NLP problem this layer
 * refuses to take on, so the pattern is rejected as `target-ambiguous` instead.
 * Accepting it costs nothing: it produced ZERO accepted effects.
 *
 * Bare `own` is kept: it is elliptical for "this ship's own" and no non-ship
 * subject precedes it anywhere in the corpus.
 */

/**
 * Nouns which, behind the demonstrative `this`, denote THE SKILL OWNER.
 *
 * The demonstrative is load-bearing and is half the rule. `this X's` points at
 * the ship the sentence is about; `that X's` / `those X's` point at somebody
 * ELSE the sentence just mentioned. The corpus settles this outright:
 *
 *   151580  "increases your SSs' and SSVs' Crit Rate by $1; if the SS or SSV is
 *            from the Sakura Empire, also increases THAT BOAT'S TRP by $2"
 *                                        -> a fleet member, NOT the caster
 *   106430  "When a ship in your Main Fleet readies a Salvo: increases
 *            THAT SHIP'S DMG dealt by $1"          -> an ally, NOT the caster
 *   1090480 "If there are OTHER Iron Blood ships in the same fleet: increases
 *            THOSE SHIP'S FP ... by $7"            -> other ships
 *
 * So the noun alone is never enough: `boat's` is only self when it is `this
 * boat's`. Each accepted noun below is proven, not assumed:
 *
 *   ship  the original marker.
 *   boat  a submarine. All 64 skills using `this boat's` are carried ONLY by
 *         SS (55) and SSV (3) hulls — no other hull says it — and the prose
 *         corefers it with `her`: "increases this boat's torpedo DMG dealt by
 *         $1 and increases HER DMG dealt against CVs" (1011390). 1012470 even
 *         says "if there are any OTHER Gato-class submarines in the same
 *         fleet", which only parses if this boat is one of them.
 *   unit  the Date A Live collaboration ships (115xxx). The prose corefers it
 *         with `her` — "Every 2 times THIS UNIT fires HER Main Guns" (115010),
 *         "when THIS UNIT takes DMG that would incapacitate HER" (115060) —
 *         and every summon in those skills is named outright (Camael, Megiddo,
 *         Zadkiel, Metatron), never called "this unit".
 *
 * Nouns are matched EXACTLY against this list, never by shape. `this barrage's`
 * uses the same demonstrative and is not the ship; it is deferred by the ledger
 * as `unsupported-self-alias` rather than swept in. A noun that is not proven
 * here is not a self reference — including plausible-sounding ones (`vessel`,
 * `submarine`, `shipgirl`, `character`), none of which occur in the corpus at
 * all and none of which are guessed at.
 */
export const SELF_ALIAS_NOUNS: readonly string[] = ["ship", "boat", "unit"];

const SELF_MARKER = /^(?:this\s+(?:ship|boat|unit)['’]s|own)\s+/i;

/** The self markers added beyond the original `this ship's` / `own`. */
export function isSelfAliasPhrase(phrase: string): boolean {
  return /^this\s+(?:boat|unit)['’]s$/i.test(phrase.trim());
}

/**
 * A `this <noun>'s` possessive whose noun is NOT a proven self reference.
 *
 * Returns the offending noun, so the ledger can name it. This is the guard that
 * keeps a future sync honest: if upstream starts writing "this vessel's", it
 * surfaces here by name instead of dissolving into `unclassified`.
 */
export function unsupportedSelfAliasNoun(phrase: string): string | null {
  const match = /\bthis\s+([a-z-]+)['’]s\b/i.exec(phrase);
  if (match === null) return null;
  const noun = match[1]!.toLowerCase();
  return SELF_ALIAS_NOUNS.includes(noun) ? null : noun;
}

/**
 * Markers that state the subject is someone ELSE. Used only to explain a
 * rejection: a clause with none of these is still rejected (as ambiguous), it is
 * never assumed to be self.
 */
const OTHER_TARGET =
  /\b(fleet|all |your |ally|allies|escort|enemy|enemies|vanguard|main fleet|other ship|the (fp|trp|avi|aa|rld|eva|acc|asw) of)\b/i;

const NEGATION = /\b(decrease[sd]?|reduce[sd]?|lower[sd]?|not)\b/i;

/* ---------------------------------------------------------------------------
 * Group targets: the player's fleet, optionally narrowed to hull types.
 * ------------------------------------------------------------------------- */

/**
 * Hull phrases that map UNAMBIGUOUSLY to one canonical code.
 *
 * Display text is never stored as identity: "DDs" and "Destroyers" both become
 * `dd`. Only forms actually observed in the corpus need be here, but the full
 * set of unambiguous names is included so a future sync cannot silently fail to
 * match a synonym.
 */
const HULL_PHRASES: ReadonlyArray<readonly [string, HullCode]> = [
  ["dd", "dd"],
  ["dds", "dd"],
  ["destroyer", "dd"],
  ["destroyers", "dd"],
  ["cl", "cl"],
  ["cls", "cl"],
  ["light cruiser", "cl"],
  ["light cruisers", "cl"],
  ["ca", "ca"],
  ["cas", "ca"],
  ["heavy cruiser", "ca"],
  ["heavy cruisers", "ca"],
  ["cb", "cb"],
  ["cbs", "cb"],
  ["large cruiser", "cb"],
  ["large cruisers", "cb"],
  ["bb", "bb"],
  ["bbs", "bb"],
  ["battleship", "bb"],
  ["battleships", "bb"],
  ["bc", "bc"],
  ["bcs", "bc"],
  ["battlecruiser", "bc"],
  ["battlecruisers", "bc"],
  ["bm", "bm"],
  ["bms", "bm"],
  ["monitor", "bm"],
  ["monitors", "bm"],
  ["cv", "cv"],
  ["cvs", "cv"],
  ["aircraft carrier", "cv"],
  ["aircraft carriers", "cv"],
  ["cvl", "cvl"],
  ["cvls", "cvl"],
  ["light carrier", "cvl"],
  ["light carriers", "cvl"],
  ["ss", "ss"],
  ["sss", "ss"],
  ["submarine", "ss"],
  ["submarines", "ss"],
  ["ssv", "ssv"],
  ["ssvs", "ssv"],
  ["cav", "cav"],
  ["cavs", "cav"],
  ["bbv", "bbv"],
  ["bbvs", "bbv"],
  ["ar", "ar"],
  ["ars", "ar"],
  ["ae", "ae"],
  ["aes", "ae"],
];

const HULL_LOOKUP: ReadonlyMap<string, HullCode> = new Map(HULL_PHRASES);

/** Exposed so the audit and the docs cannot drift from the code. */
export function hullVocabulary(): ReadonlyArray<readonly [string, HullCode]> {
  return HULL_PHRASES;
}

/**
 * Collective nouns that do NOT map to one hull. They are recognized precisely so
 * they can be REJECTED rather than guessed at.
 *
 * "Cruisers" could mean CL, CA, CB or CAV; "Carriers" could mean CV or CVL;
 * "Surface Fleet" means every hull that is not a submarine. Picking one would be
 * an invention, and picking several would assert a grouping the game does not
 * state.
 */
const AMBIGUOUS_HULL_COLLECTIVES: readonly string[] = [
  "cruiser",
  "cruisers",
  "carrier",
  "carriers",
  "capital ship",
  "capital ships",
  "escort",
  "escorts",
  "gunship",
  "gunships",
  "main gunner",
  "main gunners",
  "surface fleet",
  "surface ship",
  "surface ships",
  "torpedo ship",
  "torpedo ships",
];

export function ambiguousHullCollectives(): readonly string[] {
  return AMBIGUOUS_HULL_COLLECTIVES;
}

/**
 * Faction names. `μ` is matched OUTSIDE the word-boundary alternation on
 * purpose: JavaScript's `\b` is ASCII-only, so `\bμ\b` never fires and
 * "your μ ships" would fall through to an unrecognized hull.
 */
const FACTION_WORDS =
  /\b(eagle union|royal navy|sakura empire|iron blood|dragon empery|northern parliament|iris libre|vichya dominion|sardegna empire|eastern radiance|iris orthodoxy|tempesta|meta|collab|hololive|neptunia|kizuna)\b|μ/i;

export function mentionsFaction(phrase: string): boolean {
  return FACTION_WORDS.test(phrase);
}

/** Fleet POSITION groups — the formation side. Real, common, out of scope. */
const POSITION_WORDS =
  /\b(vanguard|main fleet|mainfleet|flagship|frontmost|backline|front row|back row)\b/i;

export function mentionsFormationSide(phrase: string): boolean {
  return POSITION_WORDS.test(phrase);
}

/**
 * Remove faction and formation-side wording from a recipient phrase.
 *
 * Needed before any ship-name lookup, because faction names are built out of
 * real ship names: the Eagle Union contains the word "Eagle", and Eagle is both
 * a ship and a ship class. Without this, "your Eagle Union ships" would be filed
 * as naming a specific ship — which it does not.
 */
export function stripRecipientQualifiers(phrase: string): string {
  return phrase
    .replace(new RegExp(FACTION_WORDS.source, "gi"), " ")
    .replace(new RegExp(POSITION_WORDS.source, "gi"), " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A ship CLASS ("Fletcher-class DDs", "Z-class DDs"). */
const SHIP_CLASS = /-class\b|\bclass\b/i;

export function mentionsShipClass(phrase: string): boolean {
  return SHIP_CLASS.test(phrase);
}

/** A recipient picked at random, or by proximity, rather than by identity. */
const RANDOM_ALLY = /\b(random|nearby|closest|nearest)\b/i;

export function mentionsRandomOrNearbyAlly(phrase: string): boolean {
  return RANDOM_ALLY.test(phrase);
}

const ENEMY_WORDS = /\b(enem(y|ies)|target|opponent)\b/i;

export function mentionsEnemy(phrase: string): boolean {
  return ENEMY_WORDS.test(phrase);
}

/** The buff explicitly excludes the caster: "your OTHER CLs". */
const OTHER_MARKER = /\bother\b/i;

/**
 * Phrases meaning "every ship in the player's fleet".
 *
 * The fleet must be the PLAYER's, stated outright. Bare "the fleet" is rejected:
 * it does not say whose.
 */
const FLEET_ALL_PHRASES: readonly RegExp[] = [
  /^your (entire )?fleet$/,
  /^all (of )?your ships$/,
  /^all ships in your fleet$/,
  /^all your ships in your fleet$/,
  /^your entire fleet$/,
];

export interface GroupTargetResult {
  readonly target: EffectTarget | null;
  readonly reason: RejectionReason | null;
}

/**
 * Turn a recipient phrase into a machine-readable target, or say why not.
 *
 * Rejects rather than guesses at every step. One unmappable token rejects the
 * whole group — a partially understood recipient is not a recipient.
 *
 * Order matters: the out-of-scope recipient classes are tested BEFORE hull
 * parsing so that "your Royal Navy DDs" is reported as a faction target rather
 * than quietly reduced to `dd`.
 */
export function classifyGroupTarget(rawPhrase: string): GroupTargetResult {
  const phrase = rawPhrase.trim().toLowerCase().replace(/\s+/g, " ");
  if (phrase === "") return { target: null, reason: "target-group-ambiguous" };

  if (ENEMY_WORDS.test(phrase)) return { target: null, reason: "non-self-target" };
  if (FACTION_WORDS.test(phrase)) return { target: null, reason: "target-faction-unsupported" };
  if (RANDOM_ALLY.test(phrase)) return { target: null, reason: "target-group-ambiguous" };
  if (POSITION_WORDS.test(phrase)) return { target: null, reason: "target-position-unsupported" };
  if (SHIP_CLASS.test(phrase)) return { target: null, reason: "target-named-ship-unsupported" };

  // "your OTHER CLs" is the ONLY wording that settles self-inclusion.
  const selfInclusion: EffectSelfInclusion = OTHER_MARKER.test(phrase) ? "excluded" : "unresolved";
  const core = phrase.replace(OTHER_MARKER, " ").replace(/\s+/g, " ").trim();

  if (FLEET_ALL_PHRASES.some((re) => re.test(core))) {
    return { target: { kind: "fleet-all", selfInclusion }, reason: null };
  }

  // A hull group must still name the PLAYER's ships: "your DDs" or
  // "all DDs in your fleet". Anything else leaves the recipient unstated.
  if (!/\byour\b/.test(core)) return { target: null, reason: "target-group-ambiguous" };

  // Strip the scaffolding, leaving only the hull tokens.
  const stripped = core
    .replace(/\bin your fleet\b/g, " ")
    .replace(/\byour\b/g, " ")
    .replace(/\ball\b/g, " ")
    .replace(/\bof\b/g, " ")
    .replace(/\bthe\b/g, " ")
    .replace(/\bships?\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (stripped === "") return { target: null, reason: "target-group-ambiguous" };

  const tokens = stripped
    .split(/,|\band\b|\//)
    .map((t) => t.trim().replace(/['’]s?$/, "").trim())
    .filter((t) => t !== "");

  if (tokens.length === 0) return { target: null, reason: "target-group-ambiguous" };

  const hulls: HullCode[] = [];
  for (const token of tokens) {
    if (AMBIGUOUS_HULL_COLLECTIVES.includes(token)) {
      // "Cruisers" / "Carriers": a real hull group, but not ONE canonical hull.
      return { target: null, reason: "target-hull-ambiguous" };
    }
    const hull = HULL_LOOKUP.get(token);
    if (hull === undefined) {
      return { target: null, reason: "target-hull-unrecognized" };
    }
    hulls.push(hull);
  }

  // A hull target is a SET: sorted, de-duplicated, so "CLs and DDs" and
  // "DDs and CLs" produce the identical target.
  const hullTypes = [...new Set(hulls)].sort();
  return { target: { kind: "fleet-hull", hullTypes, selfInclusion }, reason: null };
}

/**
 * Split a stat phrase into its listed tokens: "FP, TRP, and RLD" -> 3 tokens.
 * Used both to bind stats AND to count bindings on rejected clauses, so the two
 * counting units always reconcile.
 */
function splitStatTokens(statPhrase: string): string[] {
  return statPhrase
    .split(/,|\band\b/i)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t !== "");
}

/* ---------------------------------------------------------------------------
 * The candidate universe.
 *
 * Everything downstream counts from this scan, and the ledger's central claim —
 * that no candidate phrase silently disappears — is only as good as it is. So
 * the scan is deliberately WIDER than what the extractor can act on: a phrase it
 * cannot use still becomes a candidate, gets a shape, and is deferred by name.
 * ------------------------------------------------------------------------- */

/** Each place a buff verb starts a clause. */
const INCREASE_VERB = /increase[sd]?/gi;

/**
 * From just after the verb: `<phrase> by $N`, stopping at clause punctuation.
 *
 * The 160-character window is not cosmetic. The previous 80-character window
 * silently failed to match 12 real clauses — they were not rejected, they were
 * never seen, which is precisely the failure mode the ledger exists to make
 * impossible.
 */
const INNER_TO_PLACEHOLDER = /^\s+([^.;:!{}|]{1,160}?)\s+by\s+\$(\d+)/i;

/**
 * Does a LATER verb inside this span bind the SAME placeholder?
 *
 *   "increases its Speed by 5, and increases your fleet's AA by $1"
 *    ^--- this verb's own magnitude is the literal 5; the $1 belongs to the
 *         second clause. Letting the first verb claim the span would swallow the
 *         fleet buff whole and lose it.
 *
 * So the outer verb yields and the tighter, later clause is scanned instead.
 *
 * The test is deliberately "binds the same placeholder", not "contains a verb":
 * a phrase can hold a verb-shaped ADJECTIVE — "this ship's DECREASED FP by $1" —
 * and a naive containment check would drop that clause from the candidate
 * universe altogether, which is precisely the silent disappearance this whole
 * module exists to prevent.
 */
function yieldsToTighterClause(text: string, from: number, endIndex: number): boolean {
  const probe = /increase[sd]?/gi;
  probe.lastIndex = from;
  let nested: RegExpExecArray | null;
  while ((nested = probe.exec(text)) !== null && nested.index < endIndex) {
    const nestedEnd = nested.index + nested[0].length;
    const inner = INNER_TO_PLACEHOLDER.exec(text.slice(nestedEnd));
    if (inner !== null && nestedEnd + inner[0].length === endIndex) return true;
  }
  return false;
}

/**
 * The tail of a chained binding: "... FP by $1 AND CRIT RATE BY $2".
 *
 * Only matched immediately after a prefix span, and only when the tail carries
 * no verb of its own — a tail that says "and increases your DDs' FP by $1" is
 * already its own prefix clause, and one that says "and reduces her DMG by $3"
 * is a decrease, which is not a stat-buff candidate at all.
 */
const CHAIN_TAIL = /^(?:\s*,)?\s*and\s+([^.;:!{}|]{1,60}?)\s+by\s+\$(\d+)/i;
const TAIL_HAS_VERB = /\b(increase[sd]?|decrease[sd]?|reduce[sd]?|lower[sd]?|restore[sd]?|fires?|deals?)\b/i;

/** `<phrase> (is) increase(s|d) by $N` — the stats come BEFORE the verb. */
const POSTFIX_SPAN = /([^.;:!{}|,]{1,60}?)\s+(?:is\s+|are\s+)?increase[sd]\s+by\s+\$(\d+)/gi;

/** The ambiguous multi-placeholder tail: "... by $1 and $2". */
const PLACEHOLDER_TAIL = /^\s*and\s+\$\d+/i;

export interface CandidateSpan {
  readonly shape: ClauseShape;
  readonly evidence: string;
  /** The phrase between the verb and the placeholder. */
  readonly inner: string;
  readonly parameterIndex: number;
  readonly index: number;
  readonly endIndex: number;
  /** True when the text right after the span binds ANOTHER placeholder. */
  readonly multiBinding: boolean;
}

/**
 * Every stat-buff candidate phrase in a description, in source order.
 *
 * This is the DEFINITION of the candidate universe, and the ledger reconciles
 * against it. A span appears exactly once: a chained tail is scanned only from
 * where its prefix ended, and a postfix span that overlaps an already-claimed
 * span is not counted twice.
 *
 * OUT of the universe, by definition and on purpose: decreases, chances,
 * durations, barrages and heals. They bind `$N` too, but they are not stat
 * buffs, and a stat-buff ledger that counted them would be measuring the wrong
 * thing. That boundary is stated in the audit rather than left implicit.
 */
export function scanCandidateSpans(description: string): CandidateSpan[] {
  const text = flattenAnnotations(description);
  const spans: CandidateSpan[] = [];
  const claimed: Array<readonly [number, number]> = [];

  INCREASE_VERB.lastIndex = 0;
  let verb: RegExpExecArray | null;
  while ((verb = INCREASE_VERB.exec(text)) !== null) {
    const verbEnd = verb.index + verb[0].length;
    const m = INNER_TO_PLACEHOLDER.exec(text.slice(verbEnd));
    if (m === null) continue;
    const inner = m[1]!.trim();
    const endIndex = verbEnd + m[0].length;
    // Yield to the tighter clause that starts later inside this phrase.
    if (yieldsToTighterClause(text, verbEnd, endIndex)) continue;

    spans.push({
      shape: "prefix",
      evidence: text.slice(verb.index, endIndex).trim(),
      inner,
      parameterIndex: Number.parseInt(m[2]!, 10),
      index: verb.index,
      endIndex,
      multiBinding: PLACEHOLDER_TAIL.test(text.slice(endIndex)),
    });
    claimed.push([verb.index, endIndex]);

    // Walk the chain: "AA by $2 and RLD by $1 and EVA by $3".
    let cursor = endIndex;
    for (;;) {
      const tail = CHAIN_TAIL.exec(text.slice(cursor));
      if (tail === null) break;
      const phrase = tail[1]!.trim();
      if (TAIL_HAS_VERB.test(phrase)) break;
      const tailStart = cursor + tail[0].indexOf(phrase);
      const tailEnd = cursor + tail[0].length;
      spans.push({
        shape: "chained",
        evidence: text.slice(tailStart, tailEnd).trim(),
        inner: phrase,
        parameterIndex: Number.parseInt(tail[2]!, 10),
        index: tailStart,
        endIndex: tailEnd,
        multiBinding: PLACEHOLDER_TAIL.test(text.slice(tailEnd)),
      });
      claimed.push([tailStart, tailEnd]);
      cursor = tailEnd;
    }
  }

  POSTFIX_SPAN.lastIndex = 0;
  let post: RegExpExecArray | null;
  while ((post = POSTFIX_SPAN.exec(text)) !== null) {
    const start = post.index;
    const endIndex = start + post[0].length;
    if (claimed.some(([a, b]) => start < b && endIndex > a)) continue;
    spans.push({
      shape: "postfix",
      evidence: post[0].trim(),
      inner: post[1]!.trim(),
      parameterIndex: Number.parseInt(post[2]!, 10),
      index: start,
      endIndex,
      multiBinding: PLACEHOLDER_TAIL.test(text.slice(endIndex)),
    });
  }

  return spans.sort((a, b) => a.index - b.index || a.parameterIndex - b.parameterIndex);
}

/* ---------------------------------------------------------------------------
 * Extraction.
 * ------------------------------------------------------------------------- */

/**
 * The clause shapes the extractor can read a recipient out of.
 *
 *   GROUP-OF     "increases the FP of all DDs in your fleet by $1"
 *   POSSESSIVE   "increases your Cruisers' FP and Accuracy by $1"
 *   SELF         "increases this ship's FP by $1"
 *
 * A group shape is tried first: "the FP of all DDs in your fleet" must be read
 * as a fleet-hull recipient, never as a stat phrase that happens to mention DDs.
 */
const GROUP_OF_INNER = /^the\s+([^]{1,45}?)\s+of\s+([^]{1,80})$/i;

/**
 * The possessive form. The recipient is GREEDY on purpose, so it runs to the
 * LAST possessive apostrophe:
 *
 *   "your DDs' and CLs' TRP and RLD"
 *          ^-- a lazy match stops here, stranding "CLs'" inside the stat phrase
 *                and quietly reducing a two-hull recipient to one.
 *
 * Greedy reads the whole recipient — "your DDs' and CLs" — and leaves "TRP and
 * RLD" as the stat phrase, which is what the sentence actually says.
 */
const GROUP_POSSESSIVE_INNER = /^((?:all|your|the)\s[^]{1,80})['’]s?\s+([^]{1,45})$/i;

interface SplitClause {
  readonly targetPhrase: string;
  readonly statPhrase: string;
  /** Null when the clause has no group recipient (it is self-shaped). */
  readonly groupPhrase: string | null;
}

/** Split a candidate's inner phrase into a recipient and a stat phrase. */
function splitInner(inner: string): SplitClause {
  const of = GROUP_OF_INNER.exec(inner);
  if (of !== null) {
    return { targetPhrase: of[2]!.trim(), statPhrase: of[1]!.trim(), groupPhrase: of[2]!.trim() };
  }
  const possessive = GROUP_POSSESSIVE_INNER.exec(inner);
  if (possessive !== null) {
    return {
      targetPhrase: possessive[1]!.trim(),
      statPhrase: possessive[2]!.trim(),
      groupPhrase: possessive[1]!.trim(),
    };
  }
  const self = SELF_MARKER.exec(inner);
  if (self !== null) {
    return {
      targetPhrase: self[0].trim(),
      statPhrase: inner.slice(self[0].length).trim(),
      groupPhrase: null,
    };
  }
  // No recipient could be split off. The whole phrase is the stat phrase, and
  // the recipient is whatever the prose left unstated.
  return { targetPhrase: "", statPhrase: inner, groupPhrase: null };
}

/** A dedup key that distinguishes every dimension of a target. */
function targetKey(target: EffectTarget, stat: StatCode, parameterIndex: number): string {
  const hulls = target.kind === "fleet-hull" ? target.hullTypes.join("+") : "";
  const inclusion = target.kind === "self" ? "" : target.selfInclusion;
  return `${target.kind}|${hulls}|${inclusion}|${stat}|${parameterIndex}`;
}

/**
 * Find every stat-buff candidate clause and accept only the ones whose recipient
 * AND stat are both unambiguous.
 *
 * One effect is emitted PER STAT. A shared placeholder across a stat list
 * ("this ship's FP, AA, and RLD by $1") is deterministic — every listed stat
 * binds to `$1` — and is the only multi-stat form that is extracted.
 *
 * Only `prefix` clauses are extracted. `chained` and `postfix` clauses are
 * returned as rejected candidates with `shape-not-extracted`, so the ledger can
 * account for them.
 */
export function extractStatBuffs(
  description: string,
  parameters: readonly SkillParameter[],
): ExtractionResult {
  const effects: InferredEffect[] = [];
  const rejected: RejectedCandidate[] = [];
  const clauses: CandidateClause[] = [];
  const seen = new Set<string>();

  for (const span of scanCandidateSpans(description)) {
    const { evidence, parameterIndex, shape } = span;
    const split = splitInner(span.inner);
    const { targetPhrase, statPhrase, groupPhrase } = split;

    /* -- Recipient. -------------------------------------------------------- */
    let target: EffectTarget | null = null;
    let targetReason: RejectionReason | null = null;
    if (groupPhrase !== null) {
      const group = classifyGroupTarget(groupPhrase);
      target = group.target;
      targetReason = group.reason;
    } else if (SELF_MARKER.test(span.inner)) {
      target = { kind: "self" };
    } else {
      // The recipient must be STATED. Absence of another recipient is not
      // evidence of self, and an anaphoric pronoun is not a statement of one.
      targetReason = OTHER_TARGET.test(statPhrase) ? "non-self-target" : "target-ambiguous";
    }

    /* -- Stats. All tokens are classified, whatever the recipient did. ------ */
    const tokens = splitStatTokens(statPhrase);
    const statTokenCount = tokens.length;
    const resolved: StatCode[] = [];
    const unresolved: string[] = [];
    for (const token of tokens) {
      const stat = STAT_LOOKUP.get(token);
      if (stat !== undefined) resolved.push(stat);
      else unresolved.push(token);
    }
    const stats: StatCode[] | null = unresolved.length === 0 ? resolved : null;

    /* -- Binding and magnitude. -------------------------------------------- */
    // A second "by" means the clause already bound a magnitude to something
    // else: "Speed by 5 and FP by $1".
    const multiBinding = /\bby\b/i.test(statPhrase) || span.multiBinding;
    const negated = NEGATION.test(statPhrase);

    const parameter = parameters.find((p) => p.index === parameterIndex);
    const parameterState: ParameterState =
      parameter === undefined
        ? "missing"
        : !parameter.referenced
          ? "unreferenced"
          : parameter.levels.length === 0 ||
              !parameter.levels.every((l) => l.kind === "percent" || l.kind === "scalar")
            ? "nonnumeric"
            : "usable";

    const diagnostics = {
      shape,
      targetPhrase,
      statPhrase,
      stats,
      unresolvedStatTokens: unresolved,
      negated,
      multiBinding,
      parameterState,
    } as const;

    const reject = (reason: RejectionReason): void => {
      rejected.push({ reason, evidence, parameterIndex });
      clauses.push({
        evidence,
        parameterIndex,
        statTokenCount,
        accepted: false,
        reason,
        emitted: 0,
        targetKind: target?.kind ?? null,
        duplicateSuppressed: false,
        ...diagnostics,
      });
    };

    /* -- Gates, in the order that decides `reason`. ------------------------- */

    // A shape the extractor does not read. Recognized, counted, NOT extracted.
    if (shape !== "prefix") {
      reject("shape-not-extracted");
      continue;
    }
    if (multiBinding) {
      reject("binding-ambiguous");
      continue;
    }
    if (target === null) {
      reject(targetReason ?? "target-ambiguous");
      continue;
    }
    if (statPhrase === "" || statTokenCount === 0) {
      reject("stat-unrecognized");
      continue;
    }
    if (negated) {
      reject("negative-modifier");
      continue;
    }
    // A stat phrase that still names someone else ("DMG dealt to enemy BBs").
    if (OTHER_TARGET.test(statPhrase)) {
      reject("non-self-target");
      continue;
    }
    if (stats === null) {
      // A recognized stat wearing a qualifier ("Main Gun Crit Rate"): the
      // concept is known, the SCOPE is not modelled. Anything else is simply
      // not a stat we know.
      const token = unresolved[0]!;
      const qualified = mentionsKnownStat(token) && !isVagueTerm(token);
      reject(qualified ? "unsupported-pattern" : "stat-unrecognized");
      continue;
    }
    // The magnitude must already exist as a normalized parameter. It is never
    // read out of the text.
    if (parameterState !== "usable") {
      reject(
        parameterState === "missing"
          ? "parameter-missing"
          : parameterState === "unreferenced"
            ? "parameter-unreferenced"
            : "parameter-nonnumeric",
      );
      continue;
    }

    /* -- Accepted. --------------------------------------------------------- */
    let emitted = 0;
    for (const stat of stats) {
      // Deduplication is TARGET-AWARE: two effects differing by target kind,
      // hull set or self-inclusion are genuinely different effects.
      const key = targetKey(target, stat, parameterIndex);
      if (seen.has(key)) continue;
      seen.add(key);
      emitted += 1;
      effects.push({
        family: "stat-buff",
        target,
        stat,
        parameterIndex,
        // What the text does NOT resolve. A consumer must never read the absence
        // of a trigger as evidence of permanence.
        conditionality: "unresolved",
        confidence: "high",
        source: "description-text",
        evidence,
      });
    }

    clauses.push({
      evidence,
      parameterIndex,
      statTokenCount,
      accepted: true,
      reason: null,
      emitted,
      targetKind: target.kind,
      duplicateSuppressed: emitted === 0,
      ...diagnostics,
    });
  }

  return { effects, rejected, clauses };
}
