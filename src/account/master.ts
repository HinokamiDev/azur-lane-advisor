import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { Equipment, HullType, Ship, Skill } from "../normalization/schemas.ts";
import type { FormationSide } from "../normalization/schemas.ts";
import { EQUIPMENT_TYPES, HULL_TYPES } from "../normalization/catalogs.ts";
import { lookup } from "../normalization/lookup.ts";
import { MASTER_DIR_REL } from "../normalization/sync.ts";

/**
 * Read-only view of master data, as the account layer needs it.
 *
 * Everything here is derived from CURRENT master data on every run. The account
 * document stores none of it — only canonical ids.
 */
export interface MasterSkillView {
  readonly id: string;
  readonly name: string;
  /** From master `skill.maxLevel`. Every ship-attached skill in master has >= 1. */
  readonly maxLevel: number;
}

/**
 * One real equipment slot, derived from master `ship.equipmentSlots`.
 *
 * Every one of the 877 ships has exactly 5 slots, indexed 1..5. Slots 1-3 are
 * weapon slots whose accepted equipment types vary by hull; slots 4-5 accept
 * `auxiliary` (and, on some hulls, `asw_bomber`). Nothing here is invented:
 * `allowedTypeIds` is master's own `equipmentTypes` list, and `efficiency` is
 * master's own value.
 *
 * `slotId` is a stable machine identity derived from the deterministic slot
 * index — never from a translated label.
 */
export interface MasterShipSlot {
  readonly slotId: string;
  readonly position: number;
  /** Derived from the accepted types: a slot that accepts `auxiliary` is an aux slot. */
  readonly role: "weapon" | "auxiliary";
  readonly allowedTypeIds: readonly number[];
  /** Canonical equipment type codes, e.g. ["cl_gun"]. */
  readonly allowedTypes: readonly string[];
  /** Master's own slot efficiency. Display only — it is NOT a compatibility rule. */
  readonly efficiency: number;
}

export interface MasterShipView {
  readonly id: string;
  readonly name: string;
  readonly rarity: string;
  readonly faction: string;
  readonly hullType: string;
  /**
   * Which fleet side this ship deploys on, from master `formationSide` — the
   * game's own per-hull `team_type`. Never derived from the hull code here.
   *
   * This view satisfies `PlacementShip` structurally, so it can be handed
   * straight to `evaluatePlacement` in `src/fleet/formation.ts`.
   */
  readonly formationSide: FormationSide;
  readonly skills: readonly MasterSkillView[];
  readonly slots: readonly MasterShipSlot[];
}

/** One stat line, at +0 and at the item's real maximum enhancement. */
export interface MasterEquipmentStat {
  readonly stat: string;
  readonly base: number;
  readonly max: number;
}

export interface MasterEquipmentView {
  readonly id: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly rarity: string;
  readonly faction: string;
  readonly type: string;
  /**
   * The item's REAL maximum enhancement, from master `maxLevel`.
   *
   * This is genuinely an enhancement cap, not a tier index: for every one of the
   * 894 equipment records that carry stats, `stats[].values.length === maxLevel + 1`
   * (verified, zero exceptions) — one stat value per enhancement step from +0.
   * Observed caps are 3, 6, 7, 10, 11 and 13, so NO fixed +10/+13 may be assumed.
   */
  readonly maxEnhancement: number;
  /** Hull types that may equip this in a MAIN slot (allow-list of hull codes). */
  readonly equippableMain: readonly string[];
  /** Hull types that may equip this in a SUB slot (allow-list of hull codes). */
  readonly equippableSub: readonly string[];
  /**
   * Hull types this item may NOT be equipped on — master's `hullRestriction`,
   * which is an EXCLUSION list (most items exclude ixs/ixv/ixm).
   */
  readonly hullRestriction: readonly string[];
  readonly stats: readonly MasterEquipmentStat[];
}

export interface MasterData {
  /** Null when the id is not in current master data — the caller must NOT delete the personal record. */
  getShip(shipId: string): MasterShipView | null;
  /** Reuses the project's existing lookup logic (canonical id, source id, exact name, alias). */
  searchShips(query: string): readonly MasterShipView[];
  /** Null when the id is not in current master data — personal copies are still kept. */
  getEquipment(equipmentId: string): MasterEquipmentView | null;
  allEquipment(): readonly MasterEquipmentView[];

  /* -- raw records -------------------------------------------------------- *
   *
   * `MasterShipView` is a FLATTENED view, and its `skills` / `slots` come from
   * the ship's LEGACY top-level fields — which carry a mixed limit-break basis.
   * That is fine for the Dock and for loadouts, which are basis-independent, but
   * it is NOT safe to score off.
   *
   * These accessors hand back the untouched normalized records so that a
   * consumer (the advisor) can go through `shipAtAppliedState()` instead.
   */

  /** The untouched normalized ship. Null when the id is not in master data. */
  getShipRecord(shipId: string): Ship | null;
  /** Every normalized ship. Used to derive corpus-relative scoring references. */
  allShipRecords(): readonly Ship[];
  /** The untouched normalized skill, by its STRING id. */
  getSkillRecord(skillId: string): Skill | null;
  /** The hull catalog — needed to re-derive `formationSide` after a retrofit. */
  hullTypes(): readonly HullType[];
  /**
   * The skill-effect coverage ledger, or null when it has not been generated.
   *
   * Optional by design: the advisor still produces recommendations without it,
   * and reports its coverage confidence as `unknown` rather than pretending.
   */
  skillCoverage(): readonly SkillCoverageEntry[] | null;
}

/**
 * One clause of the skill-effect coverage ledger, as the advisor reads it.
 *
 * A structural subset of the generated report — only the fields a consumer needs
 * to judge how much of a skill we actually understand.
 */
export interface SkillCoverageEntry {
  readonly skillId: string;
  readonly disposition: "accepted" | "deferred-known" | "unclassified";
}

const SkillCoverageReport = z.object({
  entries: z.array(
    z
      .object({
        skillId: z.string(),
        disposition: z.enum(["accepted", "deferred-known", "unclassified"]),
      })
      .loose(),
  ),
});

function hullCodes(ids: readonly number[]): string[] {
  return ids.map((id) => HULL_TYPES[id] ?? String(id));
}

function equipmentView(e: Equipment): MasterEquipmentView {
  return {
    id: e.id,
    name: e.names.en ?? e.id,
    aliases: [...e.aliases].sort((a, b) => a.localeCompare(b)),
    rarity: e.rarity.code,
    faction: e.faction.code,
    type: e.type.code,
    maxEnhancement: e.maxLevel,
    // `equippableMain`/`equippableSub` are ALLOW-lists of hull type ids.
    // (`hullRestriction` is the opposite — an exclusion list, mostly ixs/ixv/ixm —
    // and is deliberately not surfaced as compatibility.)
    equippableMain: hullCodes(e.equippableMain),
    equippableSub: hullCodes(e.equippableSub),
    hullRestriction: hullCodes(e.hullRestriction),
    stats: e.stats.map((s) => ({
      stat: s.stat,
      base: s.values[0] ?? 0,
      max: s.values[s.values.length - 1] ?? 0,
    })),
  };
}

function shipName(s: Ship): string {
  return s.names.en ?? s.names.global ?? s.names.code ?? s.id;
}

/** Stable, machine-readable slot identity. Derived from the deterministic index. */
export function slotIdFor(position: number): string {
  return `slot-${position}`;
}

const AUXILIARY_TYPE_ID = 10;

function shipSlots(s: Ship): MasterShipSlot[] {
  return [...s.equipmentSlots]
    .sort((a, b) => a.slotIndex - b.slotIndex)
    .map((slot) => ({
      slotId: slotIdFor(slot.slotIndex),
      position: slot.slotIndex,
      role: slot.equipmentTypes.includes(AUXILIARY_TYPE_ID) ? "auxiliary" : "weapon",
      allowedTypeIds: [...slot.equipmentTypes].sort((a, b) => a - b),
      allowedTypes: [...slot.equipmentTypes]
        .sort((a, b) => a - b)
        .map((t) => EQUIPMENT_TYPES[t] ?? String(t)),
      efficiency: slot.efficiency,
    }));
}

/**
 * `ship.skillIds` are NUMBERS in master data while `skill.id` is a STRING.
 * Canonical ids are strings and are never coerced to numbers, so the join goes
 * through `String(...)` in this one place.
 */
function shipView(s: Ship, skillsById: ReadonlyMap<string, Skill>): MasterShipView {
  const skills: MasterSkillView[] = [];
  for (const numericId of s.skillIds) {
    const id = String(numericId);
    const skill = skillsById.get(id);
    if (!skill) continue; // unresolved master skill — surfaced by the CLI, never dropped from the account
    skills.push({ id, name: skill.name, maxLevel: skill.maxLevel });
  }
  return {
    id: s.id,
    name: shipName(s),
    rarity: s.rarity.code,
    faction: s.faction.code,
    hullType: s.hullType.code,
    formationSide: s.formationSide,
    skills,
    slots: shipSlots(s),
  };
}

export function loadMasterData(projectRoot: string): MasterData {
  const root = resolve(projectRoot, MASTER_DIR_REL);
  const shipsPath = resolve(root, "ships.json");
  const skillsPath = resolve(root, "skills.json");
  if (!existsSync(shipsPath) || !existsSync(skillsPath)) {
    throw new Error(`master data not found at ${root}. Run \`npm run data:sync\` first.`);
  }

  const equipmentPath = resolve(root, "equipment.json");
  if (!existsSync(equipmentPath)) {
    throw new Error(`master data not found at ${root}. Run \`npm run data:sync\` first.`);
  }

  const ships = z.array(Ship).parse(JSON.parse(readFileSync(shipsPath, "utf8")));
  const skills = z.array(Skill).parse(JSON.parse(readFileSync(skillsPath, "utf8")));
  const equipment = z.array(Equipment).parse(JSON.parse(readFileSync(equipmentPath, "utf8")));

  const skillsById = new Map(skills.map((s) => [s.id, s]));
  const shipsById = new Map(ships.map((s) => [s.id, s]));
  const equipmentById = new Map(equipment.map((e) => [e.id, equipmentView(e)]));
  const equipmentSorted = [...equipmentById.values()].sort((a, b) => a.id.localeCompare(b.id));

  // The hull catalog is required for a retrofit hull change to re-derive
  // `formationSide`. It is loaded lazily and tolerated as empty: a consumer that
  // never asks for retrofit `full` never needs it.
  const hullsPath = resolve(root, "hulls.json");
  const hulls: HullType[] = existsSync(hullsPath)
    ? z.array(HullType).parse(JSON.parse(readFileSync(hullsPath, "utf8")))
    : [];

  // Optional. A missing ledger means "we do not know how well we understand
  // these skills" — which is reported as `unknown` confidence, never as good.
  const coveragePath = resolve(root, "reports/skill-effect-coverage.json");
  let coverage: SkillCoverageEntry[] | null = null;
  if (existsSync(coveragePath)) {
    const parsed = SkillCoverageReport.safeParse(
      JSON.parse(readFileSync(coveragePath, "utf8")),
    );
    if (parsed.success) {
      coverage = parsed.data.entries.map((e) => ({
        skillId: e.skillId,
        disposition: e.disposition,
      }));
    }
  }

  return {
    getShip(shipId) {
      const s = shipsById.get(shipId);
      return s ? shipView(s, skillsById) : null;
    },
    getShipRecord(shipId) {
      return shipsById.get(shipId) ?? null;
    },
    allShipRecords() {
      return ships;
    },
    getSkillRecord(skillId) {
      return skillsById.get(skillId) ?? null;
    },
    hullTypes() {
      return hulls;
    },
    skillCoverage() {
      return coverage;
    },
    searchShips(query) {
      const result = lookup(projectRoot, "ship", query);
      const views: MasterShipView[] = [];
      for (const hit of result.matches) {
        const s = shipsById.get(hit.record.id);
        if (s) views.push(shipView(s, skillsById));
      }
      return views;
    },
    getEquipment(equipmentId) {
      return equipmentById.get(equipmentId) ?? null;
    },
    allEquipment() {
      return equipmentSorted;
    },
  };
}
