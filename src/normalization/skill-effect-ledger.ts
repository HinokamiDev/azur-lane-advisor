import type { Ship, Skill } from "./schemas.ts";
import {
  ambiguousHullCollectives,
  extractStatBuffs,
  isSelfAliasPhrase,
  isVagueTerm,
  mentionsEnemy,
  mentionsFaction,
  mentionsFormationSide,
  mentionsRandomOrNearbyAlly,
  mentionsShipClass,
  stripRecipientQualifiers,
  unsupportedSelfAliasNoun,
  hullVocabulary,
  type CandidateClause,
  type ClauseShape,
  type RejectionReason,
} from "./skill-effects.ts";

/**
 * The extraction coverage ledger.
 *
 * The extractor is deliberately incomplete: it rejects rather than guesses. The
 * danger of that policy is not that coverage is low — it is that a REJECTION
 * looks exactly like an ABSENCE. A clause the extractor silently failed to match
 * and a clause it consciously declined to model are indistinguishable once the
 * effect list is the only artifact. That is how a coverage gap becomes an
 * invisible coverage gap, and how "no inferred effect" quietly starts to read as
 * "no effect".
 *
 * So: REJECTED IS NOT FORGOTTEN. Every stat-buff candidate clause in the corpus
 * lands in exactly one of three dispositions —
 *
 *   accepted        the extractor emitted an inferred effect for it
 *   deferred-known  a recognized target / effect family this task does not emit
 *   unclassified    could not be reliably categorized at all
 *
 * and `accepted + deferred-known + unclassified` must equal the total number of
 * candidate clauses. That identity is the whole point: it is what makes it
 * impossible for a candidate phrase to disappear without anyone noticing.
 *
 * `unclassified` is a real bucket and it is meant to stay small but honest. A
 * classifier that swept every unknown phrase into a plausible family would
 * destroy the signal this ledger exists to carry, so the non-stat vocabulary
 * below is curated from observed evidence, never widened to "whatever is left".
 *
 * ---------------------------------------------------------------------------
 * SCOPE: this measures STAT-BUFF CANDIDATE coverage, NOT skill coverage.
 * ---------------------------------------------------------------------------
 *
 * `reconciles: true` means every `increase ... by $N` phrase has a disposition.
 * It does NOT mean a skill is understood. A skill can reconcile perfectly here
 * and still be almost entirely un-modelled, because the following are outside
 * the candidate universe and are not counted at all — not accepted, not
 * deferred, not unclassified:
 *
 *   - debuffs, and any decrease / reduce clause,
 *   - triggers, probabilities, durations, cooldowns, stacking, uptime,
 *   - barrages, airstrikes, summons, heals, shields, damage modifiers,
 *   - anything not phrased as an increase bound to a $N placeholder.
 *
 * The claim is narrow and precise: WITHIN stat-buff candidates, nothing
 * disappears silently. Do not let it grow in the retelling.
 */

/* ---------------------------------------------------------------------------
 * Dispositions and families.
 * ------------------------------------------------------------------------- */

/**
 * The number of SELF-target effects the extractor produced at commit 87bec19 —
 * measured, not guessed — before any group target existed.
 *
 * Pinned because group coverage and self coverage are extracted by the same
 * code, and a change that widens one can narrow the other without anybody
 * noticing. Widening the fleet patterns did exactly that once during this work:
 * a wider clause window let "increases its Speed by 5, and increases your
 * fleet's AA by $1" be swallowed as ONE clause, silently dropping two fleet-all
 * effects. This number is the tripwire.
 *
 * It is a floor, not an equality: growing self coverage is fine. Shrinking it is
 * a regression and must be argued for, not discovered later.
 */
export const SELF_EFFECT_BASELINE = 1319;

/**
 * The ledger as it stood at commit b0a6512, BEFORE the self-reference aliases
 * (`this boat's`, `this unit's`) were accepted as self grammar.
 *
 * Pinned so the alias work can be shown to have moved ONLY what it claims to
 * move. `fleetAllEffects` and `fleetHullEffects` are in here for exactly that
 * reason: recognizing a new self marker must not perturb a group target, and
 * asserting it is cheaper than discovering otherwise later.
 */
export const PRE_ALIAS_BASELINE = {
  selfEffects: 1319,
  fleetAllEffects: 17,
  fleetHullEffects: 34,
  acceptedClauses: 891,
  deferredKnown: 897,
  unclassified: 90,
  candidateClauses: 1878,
} as const;

export type LedgerDisposition = "accepted" | "deferred-known" | "unclassified";

/**
 * A recognized reason a clause is not extracted YET.
 *
 * Grouped by what a future extractor would actually have to build:
 *   - a RECIPIENT it cannot name,
 *   - an EFFECT that is not a stat buff,
 *   - a BINDING or clause SHAPE it cannot read.
 */
export type DeferredFamily =
  /* -- clause shapes the extractor does not read -- */
  | "chained-binding"
  | "postfix-phrasing"
  /* -- recipients the extractor cannot name -- */
  | "enemy"
  | "faction"
  | "random-or-nearby-ally"
  | "formation-side"
  | "ambiguous-hull-collective"
  | "ship-class"
  | "named-ship"
  | "unsupported-self-alias"
  | "anaphoric-pronoun"
  | "unspecified-fleet"
  /* -- effects that are not stat buffs -- */
  | "weapon-scoped-target"
  | "non-stat-phrase"
  /* -- bindings the extractor will not trust -- */
  | "negated"
  | "multi-binding"
  | "unusable-parameter";

export type FamilyKind = "shape" | "recipient" | "effect" | "binding";

export interface FamilyDefinition {
  readonly kind: FamilyKind;
  /** What the clause's recipient IS, when the family itself names one. */
  readonly namesTarget: boolean;
  readonly why: string;
  readonly recommendedExtractor: string;
}

/**
 * The registry. Every deferred family says, in one place, what it is and what a
 * future extractor would have to do — so a later phase inherits a work list
 * rather than a mystery.
 *
 * The order of the keys IS the precedence order used to pick a clause's primary
 * family when several blockers apply. Shape first (a chained tail's recipient is
 * inherited, so nothing else about it can be judged), then recipient, then
 * effect, then binding.
 */
export const DEFERRED_FAMILIES: Readonly<Record<DeferredFamily, FamilyDefinition>> = {
  "chained-binding": {
    kind: "shape",
    namesTarget: false,
    why: "A tail clause — 'increases this ship's AA by $2 AND RLD BY $1'. Its recipient is inherited from the head clause, never restated, so the tail cannot be read on its own.",
    recommendedExtractor:
      "chained-binding extractor: carry the head clause's resolved recipient across 'and <stat> by $N' tails, and bind each tail to its own parameter index.",
  },
  "postfix-phrasing": {
    kind: "shape",
    namesTarget: false,
    why: "The stats precede the verb — 'her FP and ACC increases by $3'. The extractor only reads 'increase <phrase> by $N'.",
    recommendedExtractor:
      "postfix-clause extractor: read the '<phrase> (is) increase(s|d) by $N' word order, then reuse the existing recipient and stat classification.",
  },
  enemy: {
    kind: "recipient",
    namesTarget: true,
    why: "The recipient is an enemy, so the effect is a DEBUFF, not a buff. A different effect family with a different target model.",
    recommendedExtractor:
      "enemy-debuff extractor: a separate effect family ('stat-debuff'), with an enemy target model. Must not be folded into stat-buff.",
  },
  faction: {
    kind: "recipient",
    namesTarget: true,
    why: "The recipient is every ship of a faction ('all your Sakura Empire ships').",
    recommendedExtractor:
      "faction-target extractor: resolve the faction name against the normalized `ship.faction` catalog; recipient = fleet ∩ faction. Explicitly out of scope for this task.",
  },
  "random-or-nearby-ally": {
    kind: "recipient",
    namesTarget: true,
    why: "The recipient is chosen at RUNTIME ('a random ship in your Vanguard'), so it is not a static set at all.",
    recommendedExtractor:
      "target-selection model: the recipient is probabilistic or positional and cannot be a static recipient set. Needs a selection model, not a recipient list.",
  },
  "formation-side": {
    kind: "recipient",
    namesTarget: true,
    why: "The recipient is one side of the formation — the Vanguard or the Main Fleet.",
    recommendedExtractor:
      "formation-side target extractor: recipient = fleet ∩ `ship.formationSide`. The field already exists on normalized ships.",
  },
  "ambiguous-hull-collective": {
    kind: "recipient",
    namesTarget: true,
    why: "A real hull group that does not map to ONE canonical hull: 'Cruisers' could be CL, CA, CB or CAV; 'Carriers' could be CV or CVL.",
    recommendedExtractor:
      "REQUIRES A SOURCED DECISION, NOT AN EXTRACTOR. A collective→hull-set mapping is not stated by the game text. It must be sourced and recorded as an explicit reconciliation, never guessed.",
  },
  "ship-class": {
    kind: "recipient",
    namesTarget: true,
    why: "The recipient is a ship class ('all Fletcher-class DDs in your fleet').",
    recommendedExtractor:
      "ship-class target extractor: resolve against the normalized `ship.className`; recipient = fleet ∩ class.",
  },
  "named-ship": {
    kind: "recipient",
    namesTarget: true,
    why: "The recipient is a specific named ship ('this ship's and Sheffield's FP', 'your Emden's EVA').",
    recommendedExtractor:
      "named-ship target extractor: resolve the name against the normalized ship-name catalog; recipient = that ship, if present in the fleet.",
  },
  "unsupported-self-alias": {
    kind: "recipient",
    namesTarget: false,
    why: "A 'this <noun>'s' possessive whose noun is NOT a proven self reference — e.g. 'this barrage's torpedoes'. The demonstrative looks self-referential, but the noun is not the ship, and a barrage or a summon is not the caster.",
    recommendedExtractor:
      "NONE, deliberately. This is the guard that keeps the alias vocabulary honest: a noun earns its way in only by proof (hull evidence, or pronoun coreference in the prose), never by resembling the ones already accepted. If a future sync introduces 'this vessel's', it surfaces HERE by name — instead of dissolving into `unclassified` — and can then be proven or refused on its own evidence.",
  },
  "anaphoric-pronoun": {
    kind: "recipient",
    namesTarget: false,
    why: "The recipient is a pronoun or a pointing demonstrative — 'her FP', 'its DMG', 'that ship's FP', 'that boat's TRP', 'those ship's FP'. Its antecedent is elsewhere in the sentence and is provably somebody ELSE: a fleet member (151580), an ally readying a salvo (106430), the OTHER ships in the fleet (1090480), or a summon.",
    recommendedExtractor:
      "antecedent resolution. A phrase-level extractor cannot do this safely; every occurrence must be resolved against the sentence, or left deferred forever. NOTE: 'this X's' is NOT in this family — the demonstrative 'this' points at the skill owner, and the proven nouns (ship / boat / unit) are extracted as self.",
  },
  "unspecified-fleet": {
    kind: "recipient",
    namesTarget: false,
    why: "'the fleet' — the text does not say WHOSE. Reading it as the player's fleet is an assumption, not a reading.",
    recommendedExtractor:
      "no safe extractor. Requires an upstream text fix or a sourced decision that bare 'the fleet' means the player's fleet.",
  },
  "weapon-scoped-target": {
    kind: "effect",
    namesTarget: false,
    why: "A known stat scoped to ONE weapon or slot — 'Main Gun Crit Rate', 'torpedo efficiency'. The stat is real; the scope is not modelled.",
    recommendedExtractor:
      "weapon-scoped stat extractor: needs an equipment-slot / weapon-scope model so the buff can be attached to a slot rather than to the ship.",
  },
  "non-stat-phrase": {
    kind: "effect",
    namesTarget: false,
    why: "The quantity is not a ship stat — 'DMG dealt', 'efficiency', 'EXP', 'Oxygen'. It is an outcome or a resource; mapping it onto a stat code would be an invention.",
    recommendedExtractor:
      "separate effect families (damage-modifier, resource, experience). Deliberately NOT stat-buff: 'DMG dealt' is an outcome, not a ship attribute.",
  },
  negated: {
    kind: "binding",
    namesTarget: false,
    why: "The clause decreases rather than increases, inside an 'increase' span.",
    recommendedExtractor:
      "debuff extractor: a decrease is a separate effect family and must carry its own sign.",
  },
  "multi-binding": {
    kind: "binding",
    namesTarget: false,
    why: "The clause binds more than one magnitude — 'Speed by 5 and FP by $1' — so which value `$N` belongs to is not certain from the span.",
    recommendedExtractor:
      "per-stat magnitude binding: parse each '<stat> by <value>' pair separately instead of binding one placeholder to the whole clause.",
  },
  "unusable-parameter": {
    kind: "binding",
    namesTarget: false,
    why: "Recipient and stat are both fine, but the `$N` slot is missing, unreferenced, or non-numeric upstream. A DATA gap, not a grammar gap.",
    recommendedExtractor:
      "no extractor change. This is upstream data coverage; the clause would extract cleanly the moment the parameter slot is usable.",
  },
};

/** The precedence order for choosing a clause's primary family. */
const FAMILY_PRECEDENCE = Object.keys(DEFERRED_FAMILIES) as DeferredFamily[];

/* ---------------------------------------------------------------------------
 * Recognized non-stat quantities.
 *
 * CURATED FROM OBSERVED EVIDENCE, never widened to "anything unrecognized". If
 * an unknown phrase were swept in here, `unclassified` would go to zero and the
 * ledger would stop telling us anything.
 * ------------------------------------------------------------------------- */

const NON_STAT_TERMS: readonly string[] = [
  "exp",
  "experience",
  "oxy",
  "oxygen",
  "burn rate",
  "burn damage",
  "detection gauge",
  "ramming dmg",
  "ramming damage",
  "shield",
  "barrier",
  "morale",
  "ammo",
  "fuel",
  "cooldown",
  "spread range",
  "range",
  "hp regen",
  "healing",
];

/** Weapon / slot scopes that a stat can be narrowed to but this layer cannot model. */
const WEAPON_SCOPE =
  /\b(main gun|secondary gun|aa gun|anti-air gun|torpedo|aircraft|airstrike|air strike|salvo|volley|barrage|gear slot|slot|ammo|bomber|fighter|shelling|ramming)\b/i;

/** The vague nouns, matched as whole words rather than only as a prefix. */
const VAGUE_WORDS: readonly string[] = ["damage", "dmg", "offense", "efficiency", "performance"];

/**
 * Whether a token names a quantity we RECOGNIZE as not a stat.
 *
 * Matched as a whole word ANYWHERE in the token, because the corpus wraps these
 * nouns in scaffolding: "its DMG against Light Armor enemies" and "the EXP that
 * your DDs earn" are both non-stat phrases, and a prefix-only test misses both.
 *
 * This is safe precisely because it only ever runs on tokens that ALREADY failed
 * to resolve as a stat. "Crit DMG" is a real stat code and never reaches here,
 * so the `dmg` term cannot swallow it.
 */
function isNonStatTerm(token: string): boolean {
  if (isVagueTerm(token)) return true;
  return [...NON_STAT_TERMS, ...VAGUE_WORDS].some((term) =>
    new RegExp(`(^|\\W)${term}(\\W|$)`, "i").test(token),
  );
}

/* ---------------------------------------------------------------------------
 * Ship vocabulary — real names, from real normalized data.
 * ------------------------------------------------------------------------- */

export interface ShipVocabulary {
  readonly names: ReadonlySet<string>;
  readonly classNames: ReadonlySet<string>;
  readonly maxWords: number;
}

/**
 * Build the named-ship / ship-class vocabulary from normalized ships.
 *
 * Names are NEVER invented. They come from `ship.names.en` and `ship.className`,
 * which is why this lives in a layer that has the ship catalog rather than
 * inside the extractor, which does not.
 *
 * Names that collide with a hull code, a hull collective, a faction or a
 * formation side are DROPPED. The game really does field a ship called
 * Vanguard and a hull class called Monitor, and letting either shadow the
 * formation side or the hull would misfile the clause.
 */
export function buildShipVocabulary(ships: readonly Ship[]): ShipVocabulary {
  const reserved = new Set<string>([
    ...hullVocabulary().map(([phrase]) => phrase),
    ...ambiguousHullCollectives(),
  ]);

  const keep = (raw: string | null | undefined): string | null => {
    if (typeof raw !== "string") return null;
    const name = raw.trim().toLowerCase();
    if (name.length < 2) return null;
    if (reserved.has(name)) return null;
    if (mentionsFaction(name) || mentionsFormationSide(name) || mentionsEnemy(name)) return null;
    return name;
  };

  const names = new Set<string>();
  const classNames = new Set<string>();
  for (const ship of ships) {
    const en = keep(ship.names.en);
    if (en !== null) names.add(en);
    const cls = keep(ship.className);
    if (cls !== null) classNames.add(cls);
  }

  const widest = [...names, ...classNames].reduce(
    (n, phrase) => Math.max(n, phrase.split(/\s+/).length),
    1,
  );
  return { names, classNames, maxWords: widest };
}

/** True when the phrase contains any vocabulary entry as a whole word run. */
function containsVocabulary(phrase: string, vocab: ReadonlySet<string>, maxWords: number): boolean {
  const words = phrase
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .split(/[^a-z0-9μ-]+/)
    .filter((w) => w !== "");
  for (let i = 0; i < words.length; i += 1) {
    for (let n = 1; n <= maxWords && i + n <= words.length; n += 1) {
      if (vocab.has(words.slice(i, i + n).join(" "))) return true;
    }
  }
  return false;
}

/* ---------------------------------------------------------------------------
 * Classification.
 * ------------------------------------------------------------------------- */

export interface LedgerEntry {
  readonly skillId: string;
  readonly evidence: string;
  readonly disposition: LedgerDisposition;
  readonly shape: ClauseShape;
  readonly parameterIndex: number;
  /** The EFFECT family, when the clause's quantity is a real stat. */
  readonly family: "stat-buff" | null;
  /**
   * Who receives it: an extracted target kind (`self` / `fleet-all` /
   * `fleet-hull`), a deferred recipient family, or null when the prose never
   * says.
   */
  readonly targetFamily: string | null;
  /** The primary deferred family. Null unless the disposition is deferred-known. */
  readonly deferredFamily: DeferredFamily | null;
  /** EVERY recognized blocker. A clause can be blocked on more than one axis. */
  readonly blockers: readonly DeferredFamily[];
  readonly rejectionReason: RejectionReason | null;
  readonly recommendedExtractor: string | null;
  /** Effects emitted. Non-zero only for accepted clauses. */
  readonly emitted: number;
  /**
   * The self-reference ALIAS this clause used — `this boat's` / `this unit's` —
   * or null for the original `this ship's` / `own` and for every non-self clause.
   *
   * Kept so the self-effect delta can be attributed to aliases exactly, rather
   * than inferred from the fact that a number went up.
   */
  readonly selfAliasPhrase: string | null;
}

/**
 * Every blocker that applies to a rejected clause.
 *
 * Blockers are computed from the clause's DIAGNOSTICS, not from its
 * `rejectionReason`. The reason reports the first gate that failed; a clause can
 * fail several at once, and a future extractor needs to know about all of them.
 * "increases her Main Gun efficiency by $3" is blocked by BOTH an anaphoric
 * recipient and a weapon-scoped, non-stat quantity, and fixing one alone would
 * not extract it.
 */
function blockersFor(clause: CandidateClause, vocab: ShipVocabulary): DeferredFamily[] {
  const found = new Set<DeferredFamily>();

  /* -- shape -- */
  if (clause.shape === "chained") found.add("chained-binding");
  if (clause.shape === "postfix") found.add("postfix-phrasing");

  /* -- recipient --
   * Only when the extractor could NOT name one. A clause whose recipient
   * resolved to self / fleet-all / fleet-hull has no recipient problem, and
   * "enemies" inside its STAT phrase is a damage scope, not a second audience. */
  if (clause.targetKind === null) {
    // When no group phrase was split off, the recipient hint (a pronoun, an
    // alias, a name) is at the head of the stat phrase.
    const recipient = clause.targetPhrase !== "" ? clause.targetPhrase : clause.statPhrase;
    if (mentionsEnemy(recipient)) found.add("enemy");
    if (mentionsFaction(recipient)) found.add("faction");
    if (mentionsRandomOrNearbyAlly(recipient)) found.add("random-or-nearby-ally");
    if (mentionsFormationSide(recipient)) found.add("formation-side");
    if (ambiguousHullCollectives().some((c) => new RegExp(`\\b${c}\\b`, "i").test(recipient))) {
      found.add("ambiguous-hull-collective");
    }
    // Two things must come off before a ship name can be looked for:
    //   - a trailing agent, because a ship named after "by" DEALS the effect and
    //     does not receive it ("increases its DMG taken BY JAVELIN"), and
    //   - faction and formation wording, because faction names are built from
    //     real ship names — the Eagle Union contains "Eagle", which is both a
    //     ship and a ship class.
    const audience = stripRecipientQualifiers(recipient.replace(/\bby\s+[^,]+$/i, " "));
    if (mentionsShipClass(audience) || containsVocabulary(audience, vocab.classNames, vocab.maxWords)) {
      found.add("ship-class");
    }
    if (containsVocabulary(audience, vocab.names, vocab.maxWords)) found.add("named-ship");
    // A "this <noun>'s" whose noun is not a PROVEN self reference. The proven
    // ones never reach here: they resolve to a self target upstream.
    if (unsupportedSelfAliasNoun(recipient) !== null) found.add("unsupported-self-alias");
    if (/\b(her|his|its|their|that|those|these|the target|said)\b/i.test(recipient)) {
      found.add("anaphoric-pronoun");
    }
    if (/\bfleet\b/i.test(recipient) && !/\byour\b/i.test(recipient)) found.add("unspecified-fleet");
  }

  /* -- CO-recipients, named inside the stat phrase --
   *
   *   "increases this ship's AND YOUR IRIS LIBRE DDS' FP, TRP, and ACC by $1"
   *
   * The recipient resolved to self, and then the sentence named a second
   * audience. The tell is that the stat phrase, once the self marker is gone,
   * BEGINS with "and" — a stat list never does. Restricting the scan to that
   * shape is what keeps it from misreading a damage scope ("DMG dealt to the
   * enemy Vanguard") as a second audience. */
  if (/^and\s/i.test(clause.statPhrase)) {
    const co = clause.statPhrase;
    if (mentionsFaction(co)) found.add("faction");
    if (mentionsRandomOrNearbyAlly(co)) found.add("random-or-nearby-ally");
    if (mentionsFormationSide(co)) found.add("formation-side");
    const bare = stripRecipientQualifiers(co);
    if (mentionsShipClass(bare) || containsVocabulary(bare, vocab.classNames, vocab.maxWords)) {
      found.add("ship-class");
    }
    if (containsVocabulary(bare, vocab.names, vocab.maxWords)) found.add("named-ship");
  }

  /* -- effect --
   * A weapon scope wins outright: "Main Gun efficiency" and "torpedo Crit Rate"
   * are both blocked by the SCOPE, whether or not the quantity behind it is a
   * stat we know. Fixing the vocabulary would not extract either one. */
  for (const token of clause.unresolvedStatTokens) {
    if (WEAPON_SCOPE.test(token)) found.add("weapon-scoped-target");
    else if (isNonStatTerm(token)) found.add("non-stat-phrase");
  }

  /* -- binding -- */
  if (clause.negated) found.add("negated");
  if (clause.multiBinding) found.add("multi-binding");
  if (clause.parameterState !== "usable") found.add("unusable-parameter");

  return FAMILY_PRECEDENCE.filter((family) => found.has(family));
}

/** Classify ONE candidate clause. Every clause gets exactly one disposition. */
export function classifyClause(
  skillId: string,
  clause: CandidateClause,
  vocab: ShipVocabulary,
): LedgerEntry {
  const statBuff: "stat-buff" | null =
    clause.stats !== null && clause.stats.length > 0 ? "stat-buff" : null;

  // The self marker the clause actually used, when it was one of the aliases.
  const selfAliasPhrase =
    clause.targetKind === "self" && isSelfAliasPhrase(clause.targetPhrase)
      ? clause.targetPhrase.trim().toLowerCase().replace(/’/g, "'")
      : null;

  if (clause.accepted) {
    return {
      skillId,
      evidence: clause.evidence,
      disposition: "accepted",
      shape: clause.shape,
      parameterIndex: clause.parameterIndex,
      family: "stat-buff",
      targetFamily: clause.targetKind,
      deferredFamily: null,
      blockers: [],
      rejectionReason: null,
      recommendedExtractor: null,
      emitted: clause.emitted,
      selfAliasPhrase,
    };
  }

  const blockers = blockersFor(clause, vocab);
  const primary = blockers[0] ?? null;

  // The recipient, said as precisely as the ledger can say it: the kind the
  // extractor resolved, else the deferred family that names the audience, else
  // nothing — because the prose genuinely did not say.
  const recipientFamily = blockers.find((f) => DEFERRED_FAMILIES[f].namesTarget) ?? null;
  const targetFamily = clause.targetKind ?? recipientFamily;

  return {
    skillId,
    evidence: clause.evidence,
    disposition: primary === null ? "unclassified" : "deferred-known",
    shape: clause.shape,
    parameterIndex: clause.parameterIndex,
    family: statBuff,
    targetFamily,
    deferredFamily: primary,
    blockers,
    rejectionReason: clause.reason,
    recommendedExtractor: primary === null ? null : DEFERRED_FAMILIES[primary].recommendedExtractor,
    emitted: 0,
    selfAliasPhrase,
  };
}

/* ---------------------------------------------------------------------------
 * The ledger.
 * ------------------------------------------------------------------------- */

export interface LedgerTotals {
  readonly candidateClauses: number;
  readonly accepted: number;
  readonly deferredKnown: number;
  readonly unclassified: number;
  /** accepted + deferred-known + unclassified === candidateClauses. */
  readonly reconciles: boolean;
  readonly acceptedEffects: number;
  /** Accepted clauses that emitted nothing because the effect already existed. */
  readonly duplicateSuppressed: number;
}

/**
 * Self-reference ALIAS accounting.
 *
 * Every clause that used `this boat's` or `this unit's` — the two markers proven
 * to name the skill owner — and what became of it. This exists so the growth in
 * the self-effect count can be ATTRIBUTED rather than merely observed: a number
 * that went up for an unexplained reason is not a coverage win, it is a bug that
 * has not been caught yet.
 */
export interface SelfAliasCounts {
  /** Candidate clauses using a proven alias, by phrase. */
  readonly clausesByPhrase: Readonly<Record<string, number>>;
  readonly candidateClauses: number;
  readonly acceptedClauses: number;
  readonly deferredClauses: number;
  readonly unclassifiedClauses: number;
  /** Effects emitted by alias clauses — the entire self-count delta. */
  readonly acceptedEffects: number;
  /** Alias clauses that were accepted but emitted nothing (already-seen effect). */
  readonly duplicateSuppressed: number;
  /** Alias clauses NOT accepted, by the blocker that stopped them. */
  readonly deferredByFamily: Readonly<Record<string, number>>;
  readonly acceptedExamples: readonly string[];
  readonly deferredExamples: readonly string[];
}

export interface SkillEffectLedger {
  readonly totals: LedgerTotals;
  readonly acceptedEffectsByTargetKind: Readonly<Record<string, number>>;
  readonly acceptedClausesByShape: Readonly<Record<string, number>>;
  readonly deferredByFamily: Readonly<Record<string, number>>;
  readonly deferredByTargetFamily: Readonly<Record<string, number>>;
  readonly selfAlias: SelfAliasCounts;
  /** Every candidate clause in the corpus, accepted or not. Nothing is dropped. */
  readonly entries: readonly LedgerEntry[];
}

const countBy = (keys: readonly (string | null)[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const key of keys) {
    const k = key ?? "(none)";
    out[k] = (out[k] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
};

/**
 * Build the ledger over every skill.
 *
 * Deterministic: entries come out in skill-id order, then in source order within
 * a skill, so the generated artifact is byte-stable across runs.
 */
export function buildSkillEffectLedger(
  ships: readonly Ship[],
  skills: readonly Skill[],
): SkillEffectLedger {
  const vocab = buildShipVocabulary(ships);
  const entries: LedgerEntry[] = [];

  for (const skill of [...skills].sort((a, b) => a.id.localeCompare(b.id))) {
    const { clauses } = extractStatBuffs(skill.description, skill.parameters);
    for (const clause of clauses) entries.push(classifyClause(skill.id, clause, vocab));
  }

  const accepted = entries.filter((e) => e.disposition === "accepted");
  const deferred = entries.filter((e) => e.disposition === "deferred-known");
  const unclassified = entries.filter((e) => e.disposition === "unclassified");

  const acceptedEffects = accepted.reduce((n, e) => n + e.emitted, 0);
  const effectTargets: string[] = [];
  for (const entry of accepted) {
    for (let i = 0; i < entry.emitted; i += 1) effectTargets.push(entry.targetFamily ?? "(none)");
  }

  const alias = entries.filter((e) => e.selfAliasPhrase !== null);
  const aliasAccepted = alias.filter((e) => e.disposition === "accepted");
  const aliasDeferred = alias.filter((e) => e.disposition === "deferred-known");

  const selfAlias: SelfAliasCounts = {
    clausesByPhrase: countBy(alias.map((e) => e.selfAliasPhrase)),
    candidateClauses: alias.length,
    acceptedClauses: aliasAccepted.length,
    deferredClauses: aliasDeferred.length,
    unclassifiedClauses: alias.filter((e) => e.disposition === "unclassified").length,
    acceptedEffects: aliasAccepted.reduce((n, e) => n + e.emitted, 0),
    duplicateSuppressed: aliasAccepted.filter((e) => e.emitted === 0).length,
    deferredByFamily: countBy(aliasDeferred.map((e) => e.deferredFamily)),
    acceptedExamples: aliasAccepted.slice(0, 4).map((e) => `[${e.skillId}] ${e.evidence}`),
    deferredExamples: aliasDeferred.slice(0, 4).map((e) => `[${e.skillId}] ${e.evidence}`),
  };

  return {
    totals: {
      candidateClauses: entries.length,
      accepted: accepted.length,
      deferredKnown: deferred.length,
      unclassified: unclassified.length,
      reconciles:
        accepted.length + deferred.length + unclassified.length === entries.length,
      acceptedEffects,
      duplicateSuppressed: accepted.filter((e) => e.emitted === 0).length,
    },
    acceptedEffectsByTargetKind: countBy(effectTargets),
    acceptedClausesByShape: countBy(accepted.map((e) => e.shape)),
    deferredByFamily: countBy(deferred.map((e) => e.deferredFamily)),
    deferredByTargetFamily: countBy(deferred.map((e) => e.targetFamily)),
    selfAlias,
    entries,
  };
}
