import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { Equipment, Ship, Skill } from "../normalization/schemas.ts";
import { HULL_TYPES } from "../normalization/catalogs.ts";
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

export interface MasterShipView {
  readonly id: string;
  readonly name: string;
  readonly rarity: string;
  readonly faction: string;
  readonly hullType: string;
  readonly skills: readonly MasterSkillView[];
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
}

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
    skills,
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

  return {
    getShip(shipId) {
      const s = shipsById.get(shipId);
      return s ? shipView(s, skillsById) : null;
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
