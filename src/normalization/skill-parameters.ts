import type { Skill, SkillParameter, SkillParameterLevel, SkillTokenKind } from "./schemas.ts";

/**
 * Binds a skill description's `$N` placeholders to their structured value slots.
 *
 * This is PARAMETER NORMALIZATION, not effect extraction. It answers "what is
 * the value of `$1` at level 7?" and nothing else. It never decides which stat a
 * value applies to, who it targets, when it triggers, or what the skill does.
 * That meaning exists only in the localized prose (see docs/skill-data-audit.md).
 *
 * The governing rule is conservatism: a token is classified as a number ONLY
 * when the whole token is unambiguously a number. `values` is a text-substitution
 * table, not a magnitude table — it genuinely contains barrage level references
 * ("Lv.3"), sentence fragments (" and Crit Rate by 3.0%") and empty strings — so
 * anything less than strict matching would silently invent magnitudes.
 */

/**
 * Every `$N` in a description, as distinct 1-based indices in ascending order.
 *
 * Placeholders are NOT assumed to be unique, contiguous, or ordered: 287 skills
 * repeat a placeholder, and 8 skip an index entirely (e.g. `$1` and `$3` with no
 * `$2`). A repeated `$1` is one parameter, not two, and the order a placeholder
 * appears in the prose never affects its identity — `$2` is always slot 2.
 */
export function placeholderIndices(description: string): number[] {
  const found = description.match(/\$(\d+)/g);
  if (found === null) return [];
  const indices = new Set<number>();
  for (const token of found) {
    const n = Number.parseInt(token.slice(1), 10);
    if (Number.isInteger(n)) indices.add(n);
  }
  return [...indices].sort((a, b) => a - b);
}

/**
 * Classify ONE raw token, strictly.
 *
 * The whole token must match, after trimming surrounding whitespace only. A
 * token that is a number followed by anything else is prose — including
 * `"6.6%. "` (a real value in skill 10890, where sentence punctuation bleeds
 * into the slot). Loosening this to "starts with a number" would turn
 * `" and Crit Rate by 3.0%"` into the magnitude 3, which is exactly the error
 * this layer exists to prevent.
 */
export function classifyToken(raw: string): SkillTokenKind {
  const token = raw.trim();
  if (token === "") return "empty";
  // Signed and decimal forms are accepted; none occur in current data, but the
  // upstream shape permits them and a future sync must not be misread.
  if (/^[+-]?\d+(\.\d+)?%$/.test(token)) return "percent";
  if (/^[+-]?\d+(\.\d+)?$/.test(token)) return "scalar";
  if (/^Lv\.?\s?\d+$/i.test(token)) return "level-reference";
  return "prose";
}

/**
 * The numeric magnitude of a token, or null when it has none.
 *
 * Percent is stored AS WRITTEN: `"12.5%"` -> `12.5`, never `0.125`. The `kind`
 * carries the unit, so no scaling is applied and no information is lost. A
 * level-reference is deliberately NOT a magnitude and returns null here — its
 * value is exposed separately as `referencedLevel`, so it can never be summed or
 * compared as if it were a number of points.
 */
export function numericValueOf(raw: string, kind: SkillTokenKind): number | null {
  if (kind !== "percent" && kind !== "scalar") return null;
  const token = raw.trim();
  const numeric = kind === "percent" ? token.slice(0, -1) : token;
  const parsed = Number.parseFloat(numeric);
  return Number.isFinite(parsed) ? parsed : null;
}

/** The level a `Lv.N` token points at. Null for every other kind. */
export function referencedLevelOf(raw: string, kind: SkillTokenKind): number | null {
  if (kind !== "level-reference") return null;
  const match = /(\d+)/.exec(raw.trim());
  if (match === null) return null;
  const parsed = Number.parseInt(match[1]!, 10);
  return Number.isInteger(parsed) ? parsed : null;
}

export interface SkillParameterResult {
  readonly parameters: SkillParameter[];
  /** Structural irregularities. Reported, never silently repaired. */
  readonly warnings: string[];
}

/**
 * Build the parameter table for one skill.
 *
 * One parameter per STRUCTURED VALUE SLOT — the slots are the ground truth, and
 * a slot the description never mentions is kept and marked `referenced: false`
 * rather than dropped (47 skills have such slots). A placeholder with no slot
 * behind it cannot become a parameter (there is no data for it), so it is
 * surfaced as a warning instead.
 */
export function buildSkillParameters(
  description: string,
  values: readonly (readonly string[])[],
  maxLevel: number,
): SkillParameterResult {
  const warnings: string[] = [];
  const referenced = new Set(placeholderIndices(description));

  const parameters: SkillParameter[] = values.map((slot, i) => {
    const index = i + 1;

    if (slot.length !== maxLevel) {
      warnings.push(
        `parameter $${index} has ${slot.length} level entries but maxLevel is ${maxLevel}`,
      );
    }

    const levels: SkillParameterLevel[] = slot.map((raw, levelIndex) => {
      const kind = classifyToken(raw);
      return {
        level: levelIndex + 1,
        // The raw token is ALWAYS preserved, whatever its kind.
        raw,
        kind,
        numericValue: numericValueOf(raw, kind),
        referencedLevel: referencedLevelOf(raw, kind),
      };
    });

    // A slot whose classification is not stable across levels — real, and rare
    // (9 slots): e.g. percent at low levels and a punctuated string at high ones,
    // or empty until a level at which the skill gains an extra clause.
    const kinds = new Set(levels.map((l) => l.kind));
    if (kinds.size > 1) {
      warnings.push(
        `parameter $${index} changes token kind across levels (${[...kinds].sort().join(", ")})`,
      );
    }

    return {
      index,
      placeholder: `$${index}`,
      referenced: referenced.has(index),
      levels,
    };
  });

  // A placeholder with no slot behind it: the description promises a value that
  // the structured data does not carry. 30 skills reference $N with NO values at
  // all; a handful point past the end of a shorter list.
  for (const index of referenced) {
    if (index < 1 || index > values.length) {
      warnings.push(
        values.length === 0
          ? `description references $${index} but the skill has no structured values`
          : `description references $${index} but only ${values.length} value slot(s) exist`,
      );
    }
  }

  // A slot the canonical description never mentions. Kept, never dropped.
  for (const parameter of parameters) {
    if (!parameter.referenced) {
      warnings.push(`value slot $${parameter.index} is not referenced by the description`);
    }
  }

  return { parameters, warnings };
}

/** Convenience for consumers holding a normalized skill. */
export function parametersOf(skill: Skill): readonly SkillParameter[] {
  return skill.parameters;
}
