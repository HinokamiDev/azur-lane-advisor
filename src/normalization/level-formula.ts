/**
 * The level-growth formula — DELIBERATELY ABSENT.
 *
 * This module exists to hold ONE fact, in one place, so that no consumer has to
 * decide it for itself: **we cannot project a ship's stats to a given level.**
 *
 * What the local sources DO have
 * ------------------------------
 * Growth COEFFICIENTS, and they are corroborated by two independent sources —
 * MrLar `stats[].scaling` and Fernando `growth` agree exactly (Enterprise:
 * hp 27540, aa 1322, avi 972, rld 338, hit 540, eva 336). Both cover 877 / 750
 * ships respectively. MrLar also carries `strengthen` (enhancement) values.
 *
 * What they DO NOT have
 * ---------------------
 * The FORMULA that consumes those coefficients. Nothing local states how a
 * coefficient, a base stat and a level combine into a projected stat — not the
 * divisor, not the level offset, not the rounding, not where limit-break sits in
 * the expression. The game's own `attrs_growth` table would be in raw EN
 * `ShareCfg/ship_data_statistics.json`, and in this repository that file is a
 * **2-byte stub** — the data was never fetched, so even the game's numbers are
 * not here.
 *
 * Lycoris ships PRECOMPUTED `level100` / `level120` stat blocks, but those are
 * two discrete lookups at 85.7% coverage, community-derived. They are values,
 * not a formula: they cannot answer "what are this ship's stats at level 80?",
 * which is the question a Dock level actually poses.
 *
 * Why we do not just work it out
 * -----------------------------
 * Because fitting `27540` and `5843` into an expression until they agree is
 * CURVE-FITTING, and a curve that reproduces two known points is not a sourced
 * game rule — it is a guess that happens to validate. A wrong formula would be
 * far worse than none: it produces confident, precise, wrong numbers that every
 * downstream score would silently inherit. The project's rule is explicit —
 * never reverse-engineer a game rule, and never use external wiki knowledge in
 * code.
 *
 * How to enable projection later
 * ------------------------------
 * Source the formula, record it HERE with its provenance, and set
 * `LEVEL_FORMULA` to it. Every consumer reads this module, so projection turns
 * on in one place — and `isLevelProjectionAvailable()` starts returning true, at
 * which point the advisor's warning disappears on its own.
 */

export interface LevelFormula {
  /** Where the formula was sourced from. Never "we worked it out". */
  readonly source: string;
  /** Stats it can project. */
  readonly stats: readonly string[];
  /** The projection itself. */
  readonly project: (base: number, coefficient: number, level: number) => number;
}

/**
 * NULL, and that is the finding — not an omission.
 *
 * See the module comment: the coefficients exist locally, the formula does not.
 */
export const LEVEL_FORMULA: LevelFormula | null = null;

export function isLevelProjectionAvailable(): boolean {
  return LEVEL_FORMULA !== null;
}

/** The warning a consumer must surface while projection is unavailable. */
export const LEVEL_PROJECTION_UNAVAILABLE_CODE = "level-stat-projection-unavailable";

export const LEVEL_PROJECTION_UNAVAILABLE_MESSAGE =
  "Exact level-adjusted stats are NOT available: the growth coefficients exist locally but the formula that consumes them does not, and it will not be guessed. Stats come from the selected limit-break stage; level is used only as a separate readiness signal.";
