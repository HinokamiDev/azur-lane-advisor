import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { Equipment, HullType, Ship } from "../normalization/schemas.ts";
import { MASTER_DIR_REL } from "../normalization/sync.ts";
import { shipAtAppliedState, type AppliedShipState } from "../ship-state/applied.ts";
import { analyzeEquipmentFit } from "./fit.ts";

/**
 * Equipment Community Alignment Audit — MEASUREMENT ONLY.
 *
 * It does two deterministic things and nothing else:
 *   1. extracts the exact equipment items used by the repository's equipment /
 *      equipment-fit / account tests, straight from master data by their real
 *      canonical ids, and
 *   2. runs the CURRENT Equipment Fit Engine v0 over fixed ship+slot scenarios
 *      for those items, so the report can compare the engine's reasoning against
 *      community reasoning WITHOUT changing the engine.
 *
 * It reads local master data only. No network, no account data (`.local/`), and
 * it writes nothing. The community reasoning itself is summarized by hand in
 * docs/equipment-community-alignment.md — this module supplies only the
 * reproducible local numbers.
 */

export class AlignmentAuditError extends Error {}

/* ---------------------------------------------------------------------------
 * Fixture equipment — the exact ids the tests reference.
 * ------------------------------------------------------------------------- */

/**
 * Equipment ids pulled from the test fixtures, each tagged with the test files
 * that use it. This is the DETERMINISTIC extraction the audit is built on; the
 * records themselves are read from master data, never hand-copied.
 */
const FIXTURE_SPECS: ReadonlyArray<{ id: string; tests: readonly string[] }> = [
  { id: "12000", tests: ["account/loadout", "account/fleets"] }, // Twin 152mm CL gun
  { id: "14000", tests: ["account/loadout", "equipment-fit/fit (byType bb_gun)"] }, // Triple 305mm MK8
  { id: "13000", tests: ["account/loadout"] }, // Triple 203mm CA gun
  { id: "11280", tests: ["account/loadout"] }, // Twin 127mm Mk 16 DP DD gun
  { id: "15200", tests: ["account/loadout"] }, // 533mm Triple Torpedo Mk 17
  { id: "16000", tests: ["account/loadout"] }, // Single 20mm Oerlikon AA
  { id: "1100", tests: ["account/loadout"] }, // Air Radar (aux, skill)
  { id: "1000", tests: ["account/loadout", "equipment/equipment-stats (lowest-id with stats)"] }, // Ship Maintenance Facility
  { id: "34100", tests: ["account/equipment"] }, // Twin 410mm
  { id: "34160", tests: ["account/equipment"] }, // Twin 410mm Type 3 Shell
  { id: "96000", tests: ["account/loadout"] }, // SY-1 Missile
  { id: "1060", tests: ["equipment/equipment-stats"] }, // 6CRH AP Shell (aux, skill)
  { id: "1600", tests: ["equipment/equipment-stats"] }, // Rammer (aux)
  { id: "17020", tests: ["equipment-fit/fit (byType fighter)"] }, // F2A Buffalo
];

export interface FixtureEquipment {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly rarity: string;
  readonly maxLevel: number;
  readonly hasWeapon: boolean;
  readonly hasAircraft: boolean;
  readonly skillIds: readonly number[];
  readonly stats: readonly string[];
  readonly tests: readonly string[];
}

function toFixture(e: Equipment, tests: readonly string[]): FixtureEquipment {
  return {
    id: e.id,
    name: e.names.en ?? e.id,
    type: e.type.code,
    rarity: e.rarity.code,
    maxLevel: e.maxLevel,
    hasWeapon: e.hasWeapon,
    hasAircraft: e.hasAircraft,
    skillIds: [...e.skillIds],
    stats: e.stats.map((s) => `${s.stat}[${s.values[0]}..${s.values[s.values.length - 1]}]`),
    tests,
  };
}

/* ---------------------------------------------------------------------------
 * Scenarios — one relevant ship + slot per item, fixed and deterministic.
 * ------------------------------------------------------------------------- */

/** Deterministic fixture ships (real canonical ids, verified in master data). */
const SHIP_IDS = {
  belfast: "20212", // CL, vanguard
  warspite: "20502", // BB, main
  bremerton: "10324", // CA, vanguard
  ayanami: "30105", // DD, vanguard
  enterprise: "10706", // CV, main
} as const;

interface ScenarioSpec {
  readonly label: string;
  readonly shipId: string;
  /** 1-based slot index on the applied ship. */
  readonly slotIndex: number;
  readonly equipmentId: string;
  /** null → the item's max enhancement. */
  readonly enhancement: number | null;
  readonly note: string;
}

const SCENARIO_SPECS: readonly ScenarioSpec[] = [
  {
    label: "CL gun in a CL main slot",
    shipId: SHIP_IDS.belfast,
    slotIndex: 1,
    equipmentId: "12000",
    enhancement: null,
    note: "Twin 152mm on Belfast's main CL-gun slot",
  },
  {
    label: "CL gun as a BB secondary",
    shipId: SHIP_IDS.warspite,
    slotIndex: 2,
    equipmentId: "12000",
    enhancement: null,
    note: "same gun in Warspite's secondary-battery slot",
  },
  {
    label: "BB gun (early) in a BB main slot",
    shipId: SHIP_IDS.warspite,
    slotIndex: 1,
    equipmentId: "34100",
    enhancement: null,
    note: "Twin 410mm on Warspite",
  },
  {
    label: "BB gun (Type 3 shell) in a BB main slot",
    shipId: SHIP_IDS.warspite,
    slotIndex: 1,
    equipmentId: "34160",
    enhancement: null,
    note: "Twin 410mm Type 3 — value is anti-light/AA, an armor-modifier trait",
  },
  {
    label: "BB gun (Triple 305mm) in a BB main slot",
    shipId: SHIP_IDS.warspite,
    slotIndex: 1,
    equipmentId: "14000",
    enhancement: null,
    note: "byType bb_gun fixture",
  },
  {
    label: "CA gun in a CA main slot",
    shipId: SHIP_IDS.bremerton,
    slotIndex: 1,
    equipmentId: "13000",
    enhancement: null,
    note: "Triple 203mm on Bremerton",
  },
  {
    label: "DP DD gun as a BB secondary",
    shipId: SHIP_IDS.warspite,
    slotIndex: 2,
    equipmentId: "11280",
    enhancement: null,
    note: "Twin 127mm Mk 16 — a secondary/AA gun (main hull list is empty)",
  },
  {
    label: "DP DD gun in a DD main slot",
    shipId: SHIP_IDS.ayanami,
    slotIndex: 1,
    equipmentId: "11280",
    enhancement: null,
    note: "same gun on a DD main slot — expected NOT a main gun (sub-only)",
  },
  {
    label: "Torpedo in a CL torpedo slot",
    shipId: SHIP_IDS.belfast,
    slotIndex: 2,
    equipmentId: "15200",
    enhancement: null,
    note: "533mm Triple Torpedo on Belfast",
  },
  {
    label: "AA gun (worst) in a CL AA slot",
    shipId: SHIP_IDS.belfast,
    slotIndex: 3,
    equipmentId: "16000",
    enhancement: null,
    note: "Single 20mm Oerlikon",
  },
  {
    label: "Air Radar in a CL aux slot",
    shipId: SHIP_IDS.belfast,
    slotIndex: 4,
    equipmentId: "1100",
    enhancement: null,
    note: "content-specific AA aux with a skill (skill ignored by v0)",
  },
  {
    label: "AP-shell aux in a BB aux slot",
    shipId: SHIP_IDS.warspite,
    slotIndex: 4,
    equipmentId: "1060",
    enhancement: null,
    note: "6CRH AP Shell — a BB main-gun booster (has a skill)",
  },
  {
    label: "Rammer aux in a CL aux slot",
    shipId: SHIP_IDS.belfast,
    slotIndex: 4,
    equipmentId: "1600",
    enhancement: null,
    note: "reload aux",
  },
  {
    label: "Fighter on a CV aircraft slot",
    shipId: SHIP_IDS.enterprise,
    slotIndex: 1,
    equipmentId: "17020",
    enhancement: null,
    note: "F2A Buffalo — value is air control/payload, not the AVI stat",
  },
  {
    label: "Missile on a DD main slot",
    shipId: SHIP_IDS.ayanami,
    slotIndex: 1,
    equipmentId: "96000",
    enhancement: null,
    note: "SY-1 Missile — special DDG-only gear; no DDG hull exists in master",
  },
];

export interface ScenarioResult {
  readonly label: string;
  readonly note: string;
  readonly shipId: string;
  readonly shipName: string;
  readonly hull: string;
  readonly slotIndex: number;
  readonly slotTypes: readonly string[];
  readonly equipmentId: string;
  readonly equipmentName: string;
  readonly equipmentType: string;
  readonly enhancement: number;
  readonly compatible: boolean;
  readonly placement: "main" | "sub" | null;
  readonly fitScore: number;
  readonly confidence: string;
  readonly matched: readonly { stat: string; value: number; demandWeight: number }[];
  readonly unmatched: readonly string[];
  readonly warnings: readonly string[];
  readonly explanation: readonly string[];
  /** Set when the fit call itself errored (e.g. invalid level). */
  readonly error: string | null;
}

/* ---------------------------------------------------------------------------
 * Runner.
 * ------------------------------------------------------------------------- */

export interface AlignmentAudit {
  readonly fixtures: readonly FixtureEquipment[];
  readonly scenarios: readonly ScenarioResult[];
}

const EQUIP_TYPE_CODE: Record<number, string> = {
  1: "dd_gun",
  2: "cl_gun",
  3: "ca_gun",
  4: "bb_gun",
  5: "torpedo",
  6: "aa_gun",
  7: "fighter",
  8: "torpedo_bomber",
  9: "dive_bomber",
  10: "auxiliary",
  11: "cb_gun",
  12: "seaplane",
  13: "submarine_torpedo",
  14: "depth_charge",
  15: "asw_bomber",
  17: "asw_heli",
  18: "cargo",
  20: "missile",
  21: "aa_gun_fuze",
};

function readMaster<T>(projectRoot: string, rel: string, schema: z.ZodType<T>): T {
  const path = resolve(projectRoot, `${MASTER_DIR_REL}/${rel}`);
  if (!existsSync(path)) {
    throw new AlignmentAuditError(
      `required master file missing: ${MASTER_DIR_REL}/${rel}. Run \`npm run data:sync\`.`,
    );
  }
  return schema.parse(JSON.parse(readFileSync(path, "utf8")));
}

export function runAlignmentAudit(projectRoot: string): AlignmentAudit {
  const ships = readMaster(projectRoot, "ships.json", z.array(Ship));
  const equipment = readMaster(projectRoot, "equipment.json", z.array(Equipment));
  const hulls = readMaster(projectRoot, "hulls.json", z.array(HullType));

  const shipById = new Map(ships.map((s) => [s.id, s]));
  const equipById = new Map(equipment.map((e) => [e.id, e]));

  const fixtures: FixtureEquipment[] = FIXTURE_SPECS.map((spec) => {
    const e = equipById.get(spec.id);
    if (e === undefined) {
      throw new AlignmentAuditError(`fixture equipment ${spec.id} not found in master data`);
    }
    return toFixture(e, spec.tests);
  }).sort((a, b) => a.id.localeCompare(b.id));

  const appliedCache = new Map<string, AppliedShipState>();
  const applied = (shipId: string): AppliedShipState => {
    const cached = appliedCache.get(shipId);
    if (cached !== undefined) return cached;
    const ship = shipById.get(shipId);
    if (ship === undefined) throw new AlignmentAuditError(`fixture ship ${shipId} not found`);
    const r = shipAtAppliedState(ship, { limitBreakStage: "max", retrofitMode: "none", hulls });
    if (!r.ok) throw new AlignmentAuditError(`applied state failed for ${shipId}: ${r.error.code}`);
    appliedCache.set(shipId, r.state);
    return r.state;
  };

  const scenarios: ScenarioResult[] = SCENARIO_SPECS.map((spec) => {
    const state = applied(spec.shipId);
    const equip = equipById.get(spec.equipmentId);
    if (equip === undefined) {
      throw new AlignmentAuditError(`scenario equipment ${spec.equipmentId} not found`);
    }
    const slot = state.equipmentSlots.find((s) => s.slotIndex === spec.slotIndex);
    if (slot === undefined) {
      throw new AlignmentAuditError(
        `ship ${spec.shipId} has no slot ${spec.slotIndex} (has ${state.equipmentSlots
          .map((s) => s.slotIndex)
          .join(",")})`,
      );
    }
    const enhancement = spec.enhancement ?? equip.maxLevel;
    const result = analyzeEquipmentFit(state, slot, equip, enhancement);

    const common = {
      label: spec.label,
      note: spec.note,
      shipId: state.shipId,
      shipName: state.name,
      hull: state.hullType.code,
      slotIndex: spec.slotIndex,
      slotTypes: slot.equipmentTypes.map((id) => EQUIP_TYPE_CODE[id] ?? String(id)),
      equipmentId: equip.id,
      equipmentName: equip.names.en ?? equip.id,
      equipmentType: equip.type.code,
      enhancement,
    };

    if (!result.ok) {
      return {
        ...common,
        compatible: false,
        placement: null,
        fitScore: 0,
        confidence: "unknown",
        matched: [],
        unmatched: [],
        warnings: [],
        explanation: [],
        error: result.error.code,
      };
    }

    const a = result.analysis;
    return {
      ...common,
      compatible: a.compatible,
      placement: a.placement,
      fitScore: a.fitScore,
      confidence: a.confidence,
      matched: a.matchedContributions.map((m) => ({
        stat: m.stat,
        value: m.value,
        demandWeight: m.demandWeight,
      })),
      unmatched: a.unmatchedContributions.map((m) => m.stat),
      warnings: a.warnings.map((w) => w.code),
      explanation: [...a.explanation],
      error: null,
    };
  });

  return { fixtures, scenarios };
}

/* ---------------------------------------------------------------------------
 * Formatting.
 * ------------------------------------------------------------------------- */

export function formatAlignmentAudit(audit: AlignmentAudit): string {
  const out: string[] = [];
  const line = (s = "") => out.push(s);

  line("Equipment Fit Engine — local alignment scenarios  [MEASUREMENT ONLY]");
  line("  Deterministic. Local master data only. No network, no account data.");
  line();
  line("Fixture equipment (extracted from tests)");
  for (const f of audit.fixtures) {
    line(
      `  ${f.id.padEnd(6)} ${f.type.padEnd(11)} ${f.rarity.padEnd(11)} max+${String(f.maxLevel).padStart(2)}  ${f.name}`,
    );
    line(
      `        weapon=${f.hasWeapon} aircraft=${f.hasAircraft} skills=[${f.skillIds.join(",")}] stats=[${f.stats.join(" ")}]`,
    );
    line(`        used by: ${f.tests.join(", ")}`);
  }
  line();
  line("Fit scenarios");
  for (const s of audit.scenarios) {
    line(`  • ${s.label}`);
    line(
      `      ${s.equipmentName} [${s.equipmentId}] on ${s.shipName} (${s.hull}) slot ${s.slotIndex} [${s.slotTypes.join("/")}] +${s.enhancement}`,
    );
    if (s.error !== null) {
      line(`      ERROR: ${s.error}`);
      continue;
    }
    line(
      `      compatible=${s.compatible} placement=${s.placement ?? "-"} fitScore=${s.fitScore} confidence=${s.confidence}`,
    );
    line(
      `      matched=[${s.matched.map((m) => `${m.stat}+${m.value}(w${m.demandWeight})`).join(" ") || "none"}] unmatched=[${s.unmatched.join(",") || "none"}]`,
    );
    line(`      warnings=[${s.warnings.join(", ") || "none"}]`);
  }
  line();
  return out.join("\n");
}
