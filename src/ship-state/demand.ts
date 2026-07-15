import type { AppliedShipState } from "./applied.ts";
import type { SkillCoverageEntry } from "../account/master.ts";
import type { Skill } from "../normalization/schemas.ts";
import { EQUIPMENT_STAT_CODES } from "../equipment/equipment-stats.ts";

/**
 * Ship Demand Profile v0.
 *
 * The DEMAND side of a future Equipment Fit Engine. Given an Applied Ship State,
 * it returns a deterministic, explainable profile of which equipment stats are
 * useful for that ship and why.
 *
 *   supply (previous task):  equipment + enhancement -> stat contributions
 *   demand (this task):      applied ship state       -> desired stats + weights
 *   fit (next task):         supply x demand
 *
 * It is a HEURISTIC over reliable, already-normalized signals only:
 *   1. hull type            — broad, documented per-hull stat priorities;
 *   2. formation side       — a small main/vanguard/submarine adjustment;
 *   3. applied equipment slots — slot types imply which stats the ship uses;
 *   4. accepted skill effects  — an accepted SELF stat-buff nudges that stat up;
 *      fleet-wide buffs add a `support-buffer` role hint, never self demand.
 *
 * It reads ONLY the Applied Ship State (`shipAtAppliedState()` output), never the
 * ship's legacy mixed-basis `baseStats` / `skillIds` / `equipmentSlots`.
 *
 * It does NOT score equipment, model weapon DPS or aircraft performance, extract
 * gear skills, or allocate anything. Weights are a comparable signal, not game
 * math.
 */

/* ---------------------------------------------------------------------------
 * Vocabulary.
 * ------------------------------------------------------------------------- */

/**
 * The stats a demand profile can talk about — the union of the ship, equipment
 * and skill-effect stat codes that are meaningful to DEMAND. `luck` and `range`
 * are omitted: no hull/slot/skill rule produces a useful demand for them, and
 * inventing one would be noise. `oxygen` enters only via submarine hulls;
 * `crit_rate` / `crit_damage` only via accepted skill effects.
 *
 * The order is the deterministic tie-break for output sorting.
 */
export const DEMAND_STAT_CODES = [
  "avi",
  "fp",
  "trp",
  "aa",
  "rld",
  "hit",
  "eva",
  "hp",
  "asw",
  "spd",
  "oxygen",
  "crit_rate",
  "crit_damage",
] as const;

export type DemandStatCode = (typeof DEMAND_STAT_CODES)[number];

const STAT_ORDER = new Map<string, number>(DEMAND_STAT_CODES.map((s, i) => [s, i]));

/** Stats equipment stat lines cannot supply today (see equipment-stats.ts). */
const NON_EQUIPMENT_STATS = new Set<string>(
  DEMAND_STAT_CODES.filter((s) => !(EQUIPMENT_STAT_CODES as readonly string[]).includes(s)),
);

/* ---------------------------------------------------------------------------
 * Result shapes.
 * ------------------------------------------------------------------------- */

export type DemandConfidence = "high" | "medium" | "low" | "unknown";

export type DemandWarningCode =
  | "unsupported-hull-demand"
  | "oxygen-demand-submarine-only"
  | "stat-not-supplied-by-equipment"
  | "deferred-skill-effects-not-modeled"
  | "unclassified-skill-effects-not-modeled"
  | "applied-stats-absent";

export interface DemandWarning {
  readonly code: DemandWarningCode;
  readonly message: string;
}

export interface StatDemand {
  readonly stat: DemandStatCode;
  /** Aggregated, capped at 1.0. Deterministic, finite, never NaN. */
  readonly weight: number;
  /** Human-readable, ordered by source phase (hull, formation, slots, effects). */
  readonly reason: readonly string[];
  /** Which source kinds contributed, joined canonically e.g. "hull+slots". */
  readonly source: string;
}

export interface ShipDemandProfile {
  readonly shipId: string;
  readonly name: string;
  readonly hullType: string;
  readonly formationSide: AppliedShipState["formationSide"];
  readonly statDemands: readonly StatDemand[];
  readonly roleHints: readonly string[];
  readonly warnings: readonly DemandWarning[];
  readonly confidence: DemandConfidence;
}

/**
 * Optional context to fold accepted skill effects into demand.
 *
 * Without it, the profile is hull + formation + slots only — still valid, just
 * without skill-effect nudges. `getSkill` resolves a numeric applied skill id
 * (stringified) to its normalized record; `skillCoverage` is the effect-coverage
 * ledger, used ONLY to report that a skill also has deferred / unclassified
 * clauses this model does not turn into demand.
 */
export interface ShipDemandContext {
  readonly getSkill?: (skillId: string) => Skill | null;
  readonly skillCoverage?: readonly SkillCoverageEntry[] | null;
}

/* ---------------------------------------------------------------------------
 * Tuning constants — deliberately simple and documented.
 * ------------------------------------------------------------------------- */

const WEIGHT_CAP = 1.0;
const SLOT_DEMAND = 0.2;
const AUX_SURVIVAL = 0.1;
const FORMATION_ADJ = 0.15;
const MAIN_DAMAGE_ADJ = 0.1;
const SUB_ADJ = 0.1;
const SELF_BUFF = 0.1;

/**
 * Per-hull base stat priorities. Weights are coarse on purpose — high ≈ 0.8-0.9,
 * medium ≈ 0.4-0.6 — and are the DOCUMENTED, non-overfit part of the model. A
 * hull absent here is treated conservatively (see `getShipDemandProfile`).
 */
const HULL_DEMAND: Record<string, Partial<Record<DemandStatCode, number>>> = {
  // Carriers — aviation first.
  cv: { avi: 0.9, rld: 0.5, hit: 0.5, aa: 0.5 },
  cvl: { avi: 0.9, rld: 0.5, hit: 0.5, aa: 0.5 },
  // Aviation cruiser — a hybrid.
  cav: { avi: 0.6, fp: 0.5, aa: 0.5, hp: 0.5 },
  // Battleships / battlecruisers — firepower first.
  bb: { fp: 0.9, rld: 0.5, hit: 0.5, hp: 0.5 },
  bc: { fp: 0.9, rld: 0.5, hit: 0.5, hp: 0.5 },
  bbv: { fp: 0.9, rld: 0.5, hit: 0.5, hp: 0.5 },
  // Destroyers — torpedoes, evasion, reload.
  dd: { trp: 0.8, eva: 0.8, rld: 0.7, fp: 0.4, asw: 0.4, aa: 0.4 },
  // Light / heavy cruisers.
  cl: { fp: 0.7, aa: 0.7, trp: 0.5, eva: 0.5, hp: 0.5, hit: 0.4 },
  ca: { fp: 0.8, hp: 0.6, aa: 0.5, trp: 0.4, eva: 0.4 },
  cb: { fp: 0.8, hp: 0.6, aa: 0.5, eva: 0.4 },
  // Submarines.
  ss: { trp: 0.9, oxygen: 0.8, rld: 0.6, hit: 0.5 },
  ssv: { trp: 0.8, oxygen: 0.7, avi: 0.5, rld: 0.6, hit: 0.5 },
};

/** Slot equipment-type id -> the stat it implies, and an optional role hint. */
const SLOT_TYPE_DEMAND: Record<number, { stat: DemandStatCode; role?: string }> = {
  1: { stat: "fp", role: "gunnery" }, // dd_gun
  2: { stat: "fp", role: "gunnery" }, // cl_gun
  3: { stat: "fp", role: "gunnery" }, // ca_gun
  4: { stat: "fp", role: "gunnery" }, // bb_gun
  11: { stat: "fp", role: "gunnery" }, // cb_gun
  5: { stat: "trp", role: "torpedo" }, // torpedo
  13: { stat: "trp", role: "torpedo" }, // submarine_torpedo
  6: { stat: "aa", role: "anti-air" }, // aa_gun
  21: { stat: "aa", role: "anti-air" }, // aa_gun_fuze
  7: { stat: "avi", role: "aviation" }, // fighter
  8: { stat: "avi", role: "aviation" }, // torpedo_bomber
  9: { stat: "avi", role: "aviation" }, // dive_bomber
  12: { stat: "avi", role: "aviation" }, // seaplane
  15: { stat: "avi", role: "aviation" }, // asw_bomber
  17: { stat: "asw", role: "anti-submarine" }, // asw_heli
  14: { stat: "asw", role: "anti-submarine" }, // depth_charge
};

const SUPPORTED_HULLS = new Set(Object.keys(HULL_DEMAND));

const round = (n: number): number =>
  Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;

/** One stat's running demand: capped weight, ordered reasons, source kinds. */
interface Accum {
  weight: number;
  reasons: string[];
  sources: Set<string>;
}

/* ---------------------------------------------------------------------------
 * The profile.
 * ------------------------------------------------------------------------- */

export function getShipDemandProfile(
  state: AppliedShipState,
  ctx: ShipDemandContext = {},
): ShipDemandProfile {
  const hull = state.hullType.code;
  const side = state.formationSide;
  const supported = SUPPORTED_HULLS.has(hull);

  const demand = new Map<DemandStatCode, Accum>();
  const roleHints = new Set<string>();
  const warnings: DemandWarning[] = [];
  const warned = new Set<DemandWarningCode>();
  const warn = (code: DemandWarningCode, message: string) => {
    if (warned.has(code)) return;
    warned.add(code);
    warnings.push({ code, message });
  };

  const add = (stat: DemandStatCode, amount: number, reason: string, sourceKind: string) => {
    // Oxygen is a submarine-only demand. If any non-submarine source ever tries
    // to raise it, drop the contribution and say why rather than inventing it.
    if (stat === "oxygen" && hull !== "ss" && hull !== "ssv") {
      warn(
        "oxygen-demand-submarine-only",
        "Oxygen demand applies only to submarines; a non-submarine oxygen demand was dropped.",
      );
      return;
    }
    const acc = demand.get(stat) ?? { weight: 0, reasons: [], sources: new Set<string>() };
    acc.weight = Math.min(WEIGHT_CAP, acc.weight + amount);
    acc.reasons.push(reason);
    acc.sources.add(sourceKind);
    demand.set(stat, acc);
  };

  /* -- 1. hull ----------------------------------------------------------- */
  if (supported) {
    const table = HULL_DEMAND[hull]!;
    for (const [stat, weight] of Object.entries(table)) {
      add(stat as DemandStatCode, weight!, `${hull.toUpperCase()} hull`, "hull");
    }
  } else {
    // Conservative survival demand, and say plainly that the hull is unmapped.
    add("hp", 0.3, `${hull.toUpperCase()} hull (unmapped — conservative)`, "hull");
    add("aa", 0.3, `${hull.toUpperCase()} hull (unmapped — conservative)`, "hull");
    warn(
      "unsupported-hull-demand",
      `Hull "${hull}" has no specific demand profile; a conservative survival demand was used.`,
    );
  }

  if (hull === "ss" || hull === "ssv") roleHints.add("submarine");
  if (hull === "cv" || hull === "cvl" || hull === "cav" || hull === "ssv") {
    roleHints.add("carrier");
  }

  /* -- 2. formation side ------------------------------------------------- */
  if (side === "main") {
    // Damage and HP matter more up front. Boost stats already demanded, plus HP.
    for (const stat of ["fp", "trp", "avi"] as const) {
      if (demand.has(stat)) add(stat, MAIN_DAMAGE_ADJ, "main fleet: damage weighted higher", "formation");
    }
    add("hp", MAIN_DAMAGE_ADJ, "main fleet: HP weighted higher", "formation");
  } else if (side === "vanguard") {
    for (const stat of ["eva", "hp", "aa"] as const) {
      add(stat, FORMATION_ADJ, "vanguard: survival weighted higher", "formation");
    }
  } else if (side === "submarine") {
    add("trp", SUB_ADJ, "submarine: torpedo emphasis", "formation");
    add("oxygen", SUB_ADJ, "submarine: oxygen emphasis", "formation");
  }

  /* -- 3. equipment slots ------------------------------------------------ */
  const slotTypeIds = new Set<number>();
  let hasAuxSlot = false;
  for (const slot of state.equipmentSlots) {
    for (const id of slot.equipmentTypes) {
      slotTypeIds.add(id);
      if (id === 10) hasAuxSlot = true; // auxiliary
    }
  }
  for (const id of [...slotTypeIds].sort((a, b) => a - b)) {
    const mapped = SLOT_TYPE_DEMAND[id];
    if (mapped === undefined) continue;
    add(mapped.stat, SLOT_DEMAND, `has ${mapped.stat.toUpperCase()}-type slot`, "slots");
    if (mapped.role !== undefined) roleHints.add(mapped.role);
  }
  if (hasAuxSlot) {
    // Auxiliaries are broad survival/utility gear — a small, non-specific nudge.
    add("hp", AUX_SURVIVAL, "has auxiliary slot", "slots");
    add("eva", AUX_SURVIVAL, "has auxiliary slot", "slots");
  }

  /* -- 4. accepted skill effects ---------------------------------------- */
  if (ctx.getSkill !== undefined) {
    const coverage = indexCoverage(ctx.skillCoverage ?? null);
    let anyDeferred = false;
    let anyUnclassified = false;

    for (const numericId of state.skillIds) {
      const skill = ctx.getSkill(String(numericId));
      if (skill === null) continue;
      const cov = coverage?.get(skill.id);
      if (cov !== undefined) {
        if (cov.deferred > 0) anyDeferred = true;
        if (cov.unclassified > 0) anyUnclassified = true;
      }

      for (const effect of skill.inferredEffects) {
        const stat = effect.stat;
        if (!STAT_ORDER.has(stat)) continue; // outside the demand vocabulary
        const statCode = stat as DemandStatCode;

        if (effect.target.kind === "self") {
          addSelfBuff(add, warn, statCode, skill.name);
        } else if (effect.target.kind === "fleet-hull") {
          roleHints.add("support-buffer");
          // Only counts as self demand if this ship's own hull is a target AND
          // the caster is not explicitly excluded. fleet-all is never counted as
          // self: "unresolved" self-inclusion is not a confirmation.
          const targetsOwnHull = (effect.target.hullTypes as readonly string[]).includes(hull);
          if (targetsOwnHull && effect.target.selfInclusion !== "excluded") {
            addSelfBuff(add, warn, statCode, `${skill.name} (own-hull, self benefits)`);
          }
        } else {
          // fleet-all
          roleHints.add("support-buffer");
        }
      }
    }

    if (anyDeferred) {
      warn(
        "deferred-skill-effects-not-modeled",
        "Some skills have deferred-known effect clauses that this demand model does not turn into demand.",
      );
    }
    if (anyUnclassified) {
      warn(
        "unclassified-skill-effects-not-modeled",
        "Some skills have unclassified effect clauses that this demand model does not turn into demand.",
      );
    }
  }

  /* -- assemble ---------------------------------------------------------- */
  if (state.stats === null) {
    warn(
      "applied-stats-absent",
      "The applied state carries no stat block at this stage; demand is inferred from hull, slots and effects only.",
    );
  }

  const statDemands: StatDemand[] = [...demand.entries()]
    .map(([stat, acc]) => ({
      stat,
      weight: round(acc.weight),
      // Dedup identical reason strings (several slots of one family collapse to
      // one line) while preserving first-seen order.
      reason: [...new Set(acc.reasons)],
      source: orderSources(acc.sources),
    }))
    .filter((d) => d.weight > 0)
    .sort(
      (a, b) =>
        b.weight - a.weight ||
        (STAT_ORDER.get(a.stat) ?? 0) - (STAT_ORDER.get(b.stat) ?? 0),
    );

  // A demand for a stat equipment cannot supply today (crit_rate / crit_damage).
  if (statDemands.some((d) => NON_EQUIPMENT_STATS.has(d.stat))) {
    warn(
      "stat-not-supplied-by-equipment",
      "The profile demands a stat (e.g. crit) that equipment stat lines do not supply today.",
    );
  }

  return {
    shipId: state.shipId,
    name: state.name,
    hullType: hull,
    formationSide: side,
    statDemands,
    roleHints: [...roleHints].sort(),
    warnings: warnings.sort((a, b) => a.code.localeCompare(b.code)),
    confidence: deriveConfidence(supported, state, statDemands.length),
  };
}

/** One stat's demand for a ship, or null when it is not demanded. */
export function getShipStatDemand(
  state: AppliedShipState,
  statCode: string,
  ctx: ShipDemandContext = {},
): StatDemand | null {
  return getShipDemandProfile(state, ctx).statDemands.find((d) => d.stat === statCode) ?? null;
}

/* ---------------------------------------------------------------------------
 * Helpers.
 * ------------------------------------------------------------------------- */

function addSelfBuff(
  add: (stat: DemandStatCode, amount: number, reason: string, sourceKind: string) => void,
  warn: (code: DemandWarningCode, message: string) => void,
  stat: DemandStatCode,
  skillName: string,
): void {
  add(stat, SELF_BUFF, `accepted self ${stat.toUpperCase()} buff (${skillName})`, "accepted-effects");
  if (NON_EQUIPMENT_STATS.has(stat)) {
    // Recorded here too so the demand is honest about being unfulfillable by gear.
    warn(
      "stat-not-supplied-by-equipment",
      "The profile demands a stat (e.g. crit) that equipment stat lines do not supply today.",
    );
  }
}

const SOURCE_ORDER = ["hull", "formation", "slots", "accepted-effects"];

function orderSources(sources: ReadonlySet<string>): string {
  return SOURCE_ORDER.filter((s) => sources.has(s)).join("+");
}

function indexCoverage(
  entries: readonly SkillCoverageEntry[] | null,
): ReadonlyMap<string, { deferred: number; unclassified: number }> | null {
  if (entries === null) return null;
  const index = new Map<string, { deferred: number; unclassified: number }>();
  for (const entry of entries) {
    const row = index.get(entry.skillId) ?? { deferred: 0, unclassified: 0 };
    if (entry.disposition === "deferred-known") row.deferred += 1;
    if (entry.disposition === "unclassified") row.unclassified += 1;
    index.set(entry.skillId, row);
  }
  return index;
}

function deriveConfidence(
  supported: boolean,
  state: AppliedShipState,
  demandCount: number,
): DemandConfidence {
  if (!supported) return demandCount === 0 ? "unknown" : "low";
  const hasStats = state.stats !== null;
  const hasSlots = state.equipmentSlots.length > 0;
  return hasStats && hasSlots ? "high" : "medium";
}
