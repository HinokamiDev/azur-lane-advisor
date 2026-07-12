import type { InferredEffect, SkillParameter, StatCode } from "./schemas.ts";

/**
 * A conservative, high-confidence extractor for ONE effect class: a buff the
 * skill applies to THIS SHIP'S OWN stats.
 *
 * These effects are INFERRED FROM ENGLISH PROSE. They are not structured game
 * data. The audit (docs/skill-data-audit.md) established that no local source
 * carries structured skill effects at all, so the only way to know that
 * "$1" is a firepower buff is to read the sentence — and reading sentences is
 * fallible. Everything here is therefore built to REJECT rather than guess:
 *
 *   - magnitude is never parsed from text; an effect only ever POINTS at an
 *     existing normalized `parameters[i]` by index,
 *   - a self target must be stated outright ("this ship's", "own"); it is never
 *     inferred from the absence of another target,
 *   - a single unrecognized word in the stat phrase rejects the whole candidate,
 *   - anything qualified, scoped, negated or vague is rejected.
 *
 * Coverage is deliberately incomplete. The absence of an inferred effect means
 * "this extractor was not confident", NEVER "this skill has no buff".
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
 * (56 occurrences), and it is exactly the kind of term that must NOT become a
 * stat: it is an outcome, not a ship attribute, and mapping it to `fp` would be
 * an invention.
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

/* ---------------------------------------------------------------------------
 * Rejections.
 * ------------------------------------------------------------------------- */

export type RejectionReason =
  | "non-self-target"
  | "target-ambiguous"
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
 * ONE candidate clause, and what became of it.
 *
 * Clauses and effects are DIFFERENT counting units and must never share a
 * counter: "increases this ship's FP, TRP, and RLD by $2" is ONE clause that
 * emits THREE effects. Every rejection reason is a decision about a whole
 * CLAUSE, never about a single stat.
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
const SELF_MARKER = /^(?:this ship's|this ship’s|own)\s+/i;

/**
 * Markers that state the subject is someone ELSE. Used only to explain a
 * rejection: a clause with none of these is still rejected (as ambiguous), it is
 * never assumed to be self.
 */
const OTHER_TARGET =
  /\b(fleet|all |your |ally|allies|escort|enemy|enemies|vanguard|main fleet|other ship|the (fp|trp|avi|aa|rld|eva|acc|asw) of)\b/i;

const NEGATION = /\b(decrease[sd]?|reduce[sd]?|lower[sd]?|not)\b/i;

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
 * Extraction.
 * ------------------------------------------------------------------------- */

/**
 * Find every "increase … by $N" clause and accept only the ones that are
 * unambiguously a self stat buff.
 *
 * One effect is emitted PER STAT. A shared placeholder across a stat list
 * ("increases this ship's FP, AA, and RLD by $1") is deterministic — every
 * listed stat binds to `$1` — and is the ONLY multi-stat form that occurs.
 * The ambiguous form ("FP and TRP by $1 and $2") is rejected on principle; it
 * does not occur in current data.
 */
export function extractSelfStatBuffs(
  description: string,
  parameters: readonly SkillParameter[],
): ExtractionResult {
  const effects: InferredEffect[] = [];
  const rejected: RejectedCandidate[] = [];
  const clauses: CandidateClause[] = [];
  const seen = new Set<string>();

  const text = flattenAnnotations(description);
  // The span between "increase" and "by $N", stopping at clause boundaries.
  const candidate = /increase[sd]?\s+([^.;:!{}|]{1,80}?)\s+by\s+\$(\d+)/gi;

  let match: RegExpExecArray | null;
  while ((match = candidate.exec(text)) !== null) {
    const span = match[1]!.trim();
    const parameterIndex = Number.parseInt(match[2]!, 10);
    const evidence = match[0]!.trim();

    // Syntactic stat-token count, computed for EVERY candidate so that clause
    // counts and binding counts reconcile even for rejected clauses. The self
    // marker, when present, is not a stat token.
    const selfMatch = SELF_MARKER.exec(span);
    const statPhrase = selfMatch === null ? span : span.slice(selfMatch[0].length).trim();
    const statTokenCount = splitStatTokens(statPhrase).length;

    const reject = (reason: RejectionReason): void => {
      rejected.push({ reason, evidence, parameterIndex });
      clauses.push({ evidence, parameterIndex, statTokenCount, accepted: false, reason, emitted: 0 });
    };

    // A second "by" inside the span means the clause already bound a magnitude
    // to something else: "Speed by 5 and FP by $1". Which stat $1 belongs to is
    // no longer certain from the span alone.
    if (/\bby\b/i.test(span)) {
      reject("binding-ambiguous");
      continue;
    }

    // The ambiguous multi-placeholder form. Does not occur today; rejected so it
    // cannot start being silently mis-bound after a future sync.
    if (/^\s*and\s+\$\d+/i.test(text.slice(match.index + match[0]!.length))) {
      reject("binding-ambiguous");
      continue;
    }

    // The target must be STATED. Absence of another target is not evidence of
    // self, and an anaphoric pronoun ("its own") is not a statement of it.
    if (selfMatch === null) {
      reject(OTHER_TARGET.test(span) ? "non-self-target" : "target-ambiguous");
      continue;
    }

    if (statPhrase === "") {
      reject("stat-unrecognized");
      continue;
    }

    if (NEGATION.test(statPhrase)) {
      reject("negative-modifier");
      continue;
    }

    // A stat phrase that still names someone else ("DMG dealt to enemy BBs").
    if (OTHER_TARGET.test(statPhrase)) {
      reject("non-self-target");
      continue;
    }

    // Split a list: "FP, TRP, and RLD" -> [fp, trp, rld]. Every listed stat binds
    // to the SAME placeholder.
    const tokens = splitStatTokens(statPhrase);
    if (tokens.length === 0) {
      reject("stat-unrecognized");
      continue;
    }

    const stats: StatCode[] = [];
    let failure: RejectionReason | null = null;
    for (const token of tokens) {
      const stat = STAT_LOOKUP.get(token);
      if (stat !== undefined) {
        stats.push(stat);
        continue;
      }
      // A recognized stat wearing a qualifier ("Main Gun Crit Rate", "torpedo
      // efficiency"): the concept is known, the SCOPE is not modelled.
      const qualified = STAT_PHRASES.some(([phrase]) => token.includes(phrase));
      const vague = VAGUE_TERMS.some((term) => token === term || token.startsWith(`${term} `));
      failure = vague ? "stat-unrecognized" : qualified ? "unsupported-pattern" : "stat-unrecognized";
      break;
    }
    if (failure !== null) {
      reject(failure);
      continue;
    }

    // The magnitude must already exist as a normalized parameter. It is never
    // read out of the text.
    const parameter = parameters.find((p) => p.index === parameterIndex);
    if (parameter === undefined) {
      reject("parameter-missing");
      continue;
    }
    if (!parameter.referenced) {
      reject("parameter-unreferenced");
      continue;
    }
    // EVERY level must be a usable magnitude. A parameter that is prose or a
    // barrage level at any level cannot express a stat buff.
    const usable = parameter.levels.every((l) => l.kind === "percent" || l.kind === "scalar");
    if (!usable || parameter.levels.length === 0) {
      reject("parameter-nonnumeric");
      continue;
    }

    let emitted = 0;
    for (const stat of stats) {
      // A repeated placeholder must not produce a duplicate effect.
      const key = `${stat}:${parameterIndex}`;
      if (seen.has(key)) continue;
      seen.add(key);
      emitted += 1;
      effects.push({
        family: "stat-buff",
        target: "self",
        stat,
        parameterIndex,
        // What the text does NOT resolve. See the schema: this is the whole
        // point of the field — a consumer must never read the absence of a
        // trigger as evidence of permanence.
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
    });
  }

  return { effects, rejected, clauses };
}
