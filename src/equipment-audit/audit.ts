import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { Augment, Equipment, Ship, Skill } from "../normalization/schemas.ts";
import { EQUIPMENT_TYPES } from "../normalization/catalogs.ts";
import { MASTER_DIR_REL } from "../normalization/sync.ts";
import {
  buildEffectCoverageIndex,
  getEquipmentEffectSummaryIndexed,
  type SkillCoverageEntry,
} from "../equipment/equipment-effects.ts";

/**
 * A factual inventory of what this repository knows about EQUIPMENT.
 *
 * Measurement and gap analysis only. It builds no fit model, scores no item,
 * allocates nothing, and recommends no loadout. It answers four questions and
 * nothing else:
 *
 *   1. which equipment facts are normalized today,
 *   2. which exist in a local upstream source but are NOT normalized,
 *   3. which are absent from every local source,
 *   4. which of the gaps would actually matter to a future Equipment Fit /
 *      Allocation Engine.
 *
 * Every count is PROBED from the real files rather than declared, so the report
 * cannot drift from the data it describes. Local files only: no network, and it
 * never touches `.local/` or any account data.
 */

export class EquipmentAuditError extends Error {}

/* ---------------------------------------------------------------------------
 * Sources.
 * ------------------------------------------------------------------------- */

export interface SourceFile {
  readonly label: string;
  readonly path: string;
  readonly required: boolean;
  readonly exists: boolean;
  /** null when the file could not be parsed as JSON. */
  readonly records: number | null;
  readonly bytes: number | null;
  readonly note: string;
}

const SOURCE_SPECS = [
  {
    label: "normalized equipment",
    rel: `${MASTER_DIR_REL}/equipment.json`,
    required: true,
    note: "the canonical equipment record this audit measures against",
  },
  {
    label: "normalized augments",
    rel: `${MASTER_DIR_REL}/augments.json`,
    required: false,
    note: "augment gear — a parallel record type (stats + skillUpgrades)",
  },
  {
    label: "MrLar equipments",
    rel: "external/mrlar-azur-lane-data/data/equipments.json",
    required: true,
    note: "PRIMARY upstream. Carries the full `weapon` object + `armaments[]` — damage/reload/armor_mod/barrage, none normalized",
  },
  {
    label: "MrLar augments",
    rel: "external/mrlar-azur-lane-data/data/augments.json",
    required: false,
    note: "augment source: stats, skill_upgrades, craftable",
  },
  {
    label: "MrLar barrages",
    rel: "external/mrlar-azur-lane-data/data/barrages.json",
    required: false,
    note: "structured barrage parts referenced by `weapon.barrage_id`. Not normalized",
  },
  {
    label: "MrLar special_weapons",
    rel: "external/mrlar-azur-lane-data/data/special_weapons.json",
    required: false,
    note: "standalone weapon objects (same schema as equipment `weapon`)",
  },
  {
    label: "MrLar default_equips",
    rel: "external/mrlar-azur-lane-data/data/default_equips.json",
    required: false,
    note: "starter/default gear definitions (not player-obtainable inventory)",
  },
  {
    label: "MrLar equip_upgrade_cost",
    rel: "external/mrlar-azur-lane-data/data/equip_upgrade_cost.json",
    required: false,
    note: "per-item enhancement cost: coins + items per enhance step. Structured, not normalized",
  },
  {
    label: "MrLar gear_lab",
    rel: "external/mrlar-azur-lane-data/data/gear_lab.json",
    required: false,
    note: "gear-lab craft/upgrade recipes (from/to + cost). Not normalized",
  },
  {
    label: "MrLar equip_drops",
    rel: "external/mrlar-azur-lane-data/data/equip_drops.json",
    required: false,
    note: "acquisition: prose `locations[]` + `lab_from`/`lab_to` links. Not normalized",
  },
  {
    label: "raw-EN equip_data_statistics",
    rel: "external/azur-lane-tools-data/EN/sharecfgdata/equip_data_statistics.json",
    required: false,
    note: "POPULATED (one row per enhance tier). `weapon_id` refs the STUB weapon table; `damage` is a display string",
  },
  {
    label: "raw-EN equip_data_template",
    rel: "external/azur-lane-tools-data/EN/sharecfgdata/equip_data_template.json",
    required: false,
    note: "POPULATED. Tier chain (next/prev) + enhancement material cost. No performance",
  },
  {
    label: "raw-EN weapon_property",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/weapon_property.json",
    required: false,
    note: "EMPTY STUB — the game's raw weapon-firing table is NOT in the sparse checkout. MrLar `weapon` is the only weapon source",
  },
  {
    label: "raw-EN aircraft_template",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/aircraft_template.json",
    required: false,
    note: "EMPTY STUB — raw plane table absent. MrLar `weapon`/`armaments` is the only aircraft source",
  },
  {
    label: "raw-EN barrage_template",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/barrage_template.json",
    required: false,
    note: "EMPTY STUB — raw barrage table absent. MrLar `barrages.json` is the only barrage source",
  },
  {
    label: "raw-EN spweapon_data_statistics",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/spweapon_data_statistics.json",
    required: false,
    note: "EMPTY STUB — raw special-weapon/augment stat table absent",
  },
  {
    label: "raw-EN equip_upgrade_data",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/equip_upgrade_data.json",
    required: false,
    note: "POPULATED — gear-lab upgrade recipes (coin_consume + material_consume). Second source for lab paths",
  },
  {
    label: "Fernando equipment",
    rel: "external/fernando-azur-lane/equipment.json",
    required: false,
    note: "adds PROSE `desc` + skill text + per-level stat block MrLar lacks. `damage` is a display string; no firing model",
  },
  {
    label: "Fernando equipment_skill",
    rel: "external/fernando-azur-lane/equipment_skill.json",
    required: false,
    note: "prose equipment-skill name + description",
  },
  {
    label: "Lycoris (AzurAPI) equipment",
    rel: "node_modules/@lycoristech/azurapi/data/equipment.json",
    required: false,
    note: "ABSENT — AzurAPI is ship-only. It carries per-ship slot TYPES, but no equipment catalog",
  },
  {
    label: "asset catalog (equipment)",
    rel: "data/generated/assets/equipment.json",
    required: false,
    note: "icon URL references only. No game asset is ever committed",
  },
] as const;

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function recordCount(data: unknown): number | null {
  if (Array.isArray(data)) return data.length;
  if (data !== null && typeof data === "object") return Object.keys(data).length;
  return null;
}

/* ---------------------------------------------------------------------------
 * The loaded corpus.
 * ------------------------------------------------------------------------- */

type Row = Record<string, unknown>;

interface Corpus {
  readonly equipment: readonly Equipment[];
  readonly augments: readonly Augment[];
  /** MrLar upstream rows, indexed by canonical equipment id (`id`). */
  readonly mrlar: ReadonlyMap<string, Row>;
  readonly fernando: ReadonlyMap<string, Row>;
  readonly upgradeCost: ReadonlyMap<string, unknown>;
  readonly drops: ReadonlyMap<string, Row>;
  readonly gearLab: number;
  readonly barrages: number;
  readonly assets: ReadonlyMap<string, Row>;
  readonly weaponPropertyStub: boolean;
}

const asRows = (data: unknown): Row[] => {
  if (Array.isArray(data)) return data.filter((r): r is Row => r !== null && typeof r === "object");
  if (data !== null && typeof data === "object") {
    return Object.values(data as Record<string, unknown>).filter(
      (r): r is Row => r !== null && typeof r === "object",
    );
  }
  return [];
};

/** Index MrLar-shaped rows by the canonical id they carry as `id`. */
function indexById(data: unknown, key = "id"): Map<string, Row> {
  const out = new Map<string, Row>();
  for (const row of asRows(data)) {
    const value = row[key];
    if (typeof value === "string" || typeof value === "number") {
      const id = String(value);
      if (!out.has(id)) out.set(id, row);
    }
  }
  return out;
}

/** Index a plain id-keyed object (values need not be objects). */
function indexKeyed(data: unknown): Map<string, unknown> {
  const out = new Map<string, unknown>();
  if (data !== null && typeof data === "object" && !Array.isArray(data)) {
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) out.set(k, v);
  }
  return out;
}

/**
 * Index an object whose KEYS are the canonical ids and whose values are the
 * records (Fernando equipment has no `id` field on the record — the id is the
 * object key).
 */
function indexByObjectKey(data: unknown): Map<string, Row> {
  const out = new Map<string, Row>();
  if (data !== null && typeof data === "object" && !Array.isArray(data)) {
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
      if (obj(v)) out.set(k, v);
    }
  }
  return out;
}

/* ---------------------------------------------------------------------------
 * Probes over an MrLar equipment row.
 * ------------------------------------------------------------------------- */

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const arr = (v: unknown): v is unknown[] => Array.isArray(v) && v.length > 0;
const obj = (v: unknown): v is Row => v !== null && typeof v === "object" && !Array.isArray(v);

const mr = (c: Corpus, e: Equipment): Row | undefined => c.mrlar.get(e.id);
const weaponOf = (c: Corpus, e: Equipment): Row | null => {
  const w = mr(c, e)?.["weapon"];
  return obj(w) ? w : null;
};
const armamentsOf = (c: Corpus, e: Equipment): unknown[] => {
  const a = mr(c, e)?.["armaments"];
  return Array.isArray(a) ? a : [];
};

/* ---------------------------------------------------------------------------
 * Facts.
 * ------------------------------------------------------------------------- */

export type FactStatus = "normalized" | "upstream-only" | "missing";
export type ValueShape = "structured" | "prose" | "mixed" | "none";
export type Priority = "high" | "medium" | "low";
export type Category =
  | "identity"
  | "compatibility"
  | "enhancement / stats"
  | "weapon performance"
  | "aircraft"
  | "skills / effects"
  | "upgrade / acquisition"
  | "assets";

export interface EquipmentFact {
  readonly category: Category;
  readonly fact: string;
  readonly status: FactStatus;
  readonly coverage: number;
  readonly coveragePercent: number;
  readonly normalizedField: string | null;
  readonly source: string;
  readonly shape: ValueShape;
  readonly optimizerSafe: boolean;
  readonly priority: Priority;
  readonly note: string;
}

interface FactSpec {
  readonly category: Category;
  readonly fact: string;
  readonly status: FactStatus;
  readonly normalizedField: string | null;
  readonly source: string;
  readonly shape: ValueShape;
  readonly optimizerSafe: boolean;
  readonly priority: Priority;
  readonly note: string;
  /** Counts the items for which this fact is genuinely present. */
  readonly present: (e: Equipment, c: Corpus) => boolean;
}

const NEVER = (): boolean => false;

/**
 * The inventory.
 *
 * `status` is a claim and `present` is the evidence for it. They are kept apart
 * on purpose: a fact declared `normalized` whose probe finds it on zero items is
 * a bug the report will show rather than hide.
 */
const FACTS: readonly FactSpec[] = [
  /* -- identity ---------------------------------------------------------- */
  {
    category: "identity",
    fact: "canonical equipment id",
    status: "normalized",
    normalizedField: "id",
    source: "MrLar id",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "stable string. Never coerced to a number",
    present: (e) => e.id.length > 0,
  },
  {
    category: "identity",
    fact: "name (en)",
    status: "normalized",
    normalizedField: "names.en",
    source: "MrLar + AzurLaneTools + Fernando",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "corroborated across three sources",
    present: (e) => typeof e.names.en === "string" && (e.names.en?.length ?? 0) > 0,
  },
  {
    category: "identity",
    fact: "aliases",
    status: "normalized",
    normalizedField: "aliases",
    source: "MrLar meta/equip_aliases + record aliases",
    shape: "structured",
    optimizerSafe: true,
    priority: "low",
    note: "SPARSE — most items carry none",
    present: (e) => e.aliases.length > 0,
  },
  {
    category: "identity",
    fact: "rarity",
    status: "normalized",
    normalizedField: "rarity",
    source: "MrLar (Fernando corroborates)",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "code + id",
    present: (e) => e.rarity.code.length > 0 && e.rarity.code !== "unknown",
  },
  {
    category: "identity",
    fact: "equipment type",
    status: "normalized",
    normalizedField: "type",
    source: "MrLar type (AzurLaneTools corroborates)",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "dd_gun / cl_gun / torpedo / fighter / auxiliary / … — the slot-match key",
    present: (e) => e.type.code.length > 0 && e.type.code !== "unknown",
  },
  {
    category: "identity",
    fact: "faction / nationality",
    status: "normalized",
    normalizedField: "faction",
    source: "MrLar nation",
    shape: "structured",
    optimizerSafe: true,
    priority: "medium",
    note: "universal (0) for most gear; relevant to nation-locked skill synergies",
    present: (e) => e.faction.code.length > 0,
  },
  {
    category: "identity",
    fact: "tech level / tier",
    status: "normalized",
    normalizedField: "tech",
    source: "MrLar tech",
    shape: "structured",
    optimizerSafe: true,
    priority: "medium",
    note: "T0..T3 gear tier — a coarse quality signal",
    present: (e) => num(e.tech),
  },
  {
    category: "identity",
    fact: "limit group (mutual-exclusion group)",
    status: "normalized",
    normalizedField: "limitGroup",
    source: "MrLar limit_group",
    shape: "structured",
    optimizerSafe: true,
    priority: "low",
    note: "0 = ungrouped. Groups gate 'only one per fleet' style limits; meaning is not modelled",
    present: (e) => e.limitGroup > 0,
  },
  {
    category: "identity",
    fact: "speciality label",
    status: "normalized",
    normalizedField: "speciality",
    source: "MrLar speciality",
    shape: "prose",
    optimizerSafe: false,
    priority: "low",
    note: "free-text tag ('Lock', 'Volley', 'Torpedo', 'N/A'). A hint, not a rule",
    present: (e) => e.speciality.length > 0 && e.speciality !== "N/A",
  },
  {
    category: "identity",
    fact: "category labels / tags",
    status: "normalized",
    normalizedField: "labels",
    source: "MrLar labels",
    shape: "structured",
    optimizerSafe: true,
    priority: "low",
    note: "structured tag list (nation/type/mount tags). Useful for grouping, not scoring",
    present: (e) => e.labels.length > 0,
  },
  {
    category: "identity",
    fact: "obtainable flag",
    status: "normalized",
    normalizedField: "obtainable",
    source: "MrLar obtainable",
    shape: "structured",
    optimizerSafe: true,
    priority: "medium",
    note: "whether the item can currently be acquired at all",
    present: (e) => e.obtainable,
  },
  {
    category: "identity",
    fact: "important flag",
    status: "normalized",
    normalizedField: "important",
    source: "MrLar important",
    shape: "structured",
    optimizerSafe: true,
    priority: "low",
    note: "upstream 'notable' hint. Opinion-adjacent — do not treat as a tier",
    present: (e) => e.important,
  },
  {
    category: "identity",
    fact: "server availability (EN/JP/CN)",
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar servers",
    shape: "structured",
    optimizerSafe: false,
    priority: "medium",
    note: "present on the MrLar record, DROPPED in normalization (ships keep it, equipment does not)",
    present: (e, c) => arr(mr(c, e)?.["servers"]),
  },
  {
    category: "identity",
    fact: "prose description",
    status: "upstream-only",
    normalizedField: null,
    source: "Fernando desc; raw-EN equip_data_statistics.descrip",
    shape: "prose",
    optimizerSafe: false,
    priority: "low",
    note: "flavour text. MrLar equipment has none",
    present: (e, c) => typeof c.fernando.get(e.id)?.["desc"] === "string",
  },
  {
    category: "identity",
    fact: "per-field provenance",
    status: "normalized",
    normalizedField: "provenance",
    source: "normalization",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "every normalized field carries source + commit + sourceId",
    present: (e) => Object.keys(e.provenance).length > 0,
  },

  /* -- compatibility ----------------------------------------------------- */
  {
    category: "compatibility",
    fact: "hull allow-list (main slot)",
    status: "normalized",
    normalizedField: "equippableMain",
    source: "MrLar equippable_main",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "hull type ids that take this as a PRIMARY armament. Drives compatibility.ts placement",
    present: (e) => e.equippableMain.length > 0,
  },
  {
    category: "compatibility",
    fact: "hull allow-list (sub slot)",
    status: "normalized",
    normalizedField: "equippableSub",
    source: "MrLar equippable_sub",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "hull type ids that take this as a SECONDARY (e.g. a DD gun in a CA sub slot)",
    present: (e) => e.equippableSub.length > 0,
  },
  {
    category: "compatibility",
    fact: "hull restriction (exclusion list)",
    status: "normalized",
    normalizedField: "hullRestriction",
    source: "MrLar hull_restriction",
    shape: "structured",
    optimizerSafe: true,
    priority: "medium",
    note: "hulls this item may NOT go on (mostly ixs/ixv/ixm). Enforced in compatibility.ts",
    present: (e) => e.hullRestriction.length > 0,
  },
  {
    category: "compatibility",
    fact: "equipment-type → slot match",
    status: "normalized",
    normalizedField: "type (+ ship.equipmentSlots[].equipmentTypes)",
    source: "MrLar type vs ship slot types",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "the slot allow-list lives on the SHIP; the item carries its single type. Both normalized",
    present: (e) => e.type.id > 0,
  },
  {
    category: "compatibility",
    fact: "unique / exclusive-to-ship restriction",
    status: "missing",
    normalizedField: null,
    source: "none (no per-item unique-gear table locally)",
    shape: "none",
    optimizerSafe: false,
    priority: "medium",
    note: "some gear is bound to one ship in-game; no local source states that beyond hull/type. limit_group is the closest signal",
    present: NEVER,
  },

  /* -- enhancement / stats ---------------------------------------------- */
  {
    category: "enhancement / stats",
    fact: "enhancement cap",
    status: "normalized",
    normalizedField: "maxLevel",
    source: "MrLar max",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "the real per-item cap (observed 3/6/7/10/11/13). NOT a fixed +10/+13",
    present: (e) => num(e.maxLevel),
  },
  {
    category: "enhancement / stats",
    fact: "stat values by enhancement level",
    status: "normalized",
    normalizedField: "stats[].values",
    source: "MrLar stats[].values",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "one value per enhance step from +0; values.length === maxLevel+1 (verified, zero exceptions). Deterministic",
    present: (e) => e.stats.length > 0,
  },
  {
    category: "enhancement / stats",
    fact: "which stats an item grants",
    status: "normalized",
    normalizedField: "stats[].stat",
    source: "MrLar stats[].stat",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "canonical codes (fp/trp/aa/avi/hp/rld/hit/eva/asw/spd/luck/oxygen)",
    present: (e) => e.stats.length > 0,
  },
  {
    category: "enhancement / stats",
    fact: "flat vs percent stat values",
    status: "normalized",
    normalizedField: "stats[].values (all flat additive)",
    source: "MrLar stats",
    shape: "structured",
    optimizerSafe: true,
    priority: "medium",
    note: "equipment stat lines are FLAT additive; no percent stat appears on any item stat block",
    present: (e) => e.stats.length > 0,
  },

  /* -- weapon performance (NORMALIZED from MrLar `weapon`; raw table is a STUB) */
  {
    category: "weapon performance",
    fact: "weapon damage (per enhancement)",
    status: "normalized",
    normalizedField: "weaponPerformance.damage",
    source: "MrLar weapon.damage[]",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "per-enhance series, aligned to maxLevel+1. SOURCE FACT, never combined into DPS",
    present: (e) => (e.weaponPerformance?.damage?.length ?? 0) > 0,
  },
  {
    category: "weapon performance",
    fact: "reload / rate of fire (per enhancement)",
    status: "normalized",
    normalizedField: "weaponPerformance.reload",
    source: "MrLar weapon.reload[]",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "per-enhance series; higher is SLOWER. Never inverted into a rate here",
    present: (e) => (e.weaponPerformance?.reload?.length ?? 0) > 0,
  },
  {
    category: "weapon performance",
    fact: "damage coefficient",
    status: "normalized",
    normalizedField: "weaponPerformance.coefficient",
    source: "MrLar weapon.coefficient[]",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "per-enhance multiplier series, preserved separately from damage",
    present: (e) => (e.weaponPerformance?.coefficient?.length ?? 0) > 0,
  },
  {
    category: "weapon performance",
    fact: "armor modifier (light / medium / heavy)",
    status: "normalized",
    normalizedField: "weaponPerformance.armorModifiers",
    source: "MrLar weapon.armor_mod[3]",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "3-way modifier, labelled in MrLar/AL source order [light,medium,heavy]",
    present: (e) => e.weaponPerformance?.armorModifiers != null,
  },
  {
    category: "weapon performance",
    fact: "barrel / round / volley count",
    status: "normalized",
    normalizedField: "weaponPerformance.count / volley / ammo",
    source: "MrLar weapon.count, weapon.ammo, weapon.volley_info",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "count is a scalar; volley is a [a,b] pair; both preserved verbatim",
    present: (e) => e.weaponPerformance?.count != null,
  },
  {
    category: "weapon performance",
    fact: "range (min / max)",
    status: "normalized",
    normalizedField: "weaponPerformance.range",
    source: "MrLar weapon.range",
    shape: "structured",
    optimizerSafe: true,
    priority: "medium",
    note: "a [min,max] pair. velocity / spread / spread_angle (prose) are NOT normalized",
    present: (e) => e.weaponPerformance?.range != null,
  },
  {
    category: "weapon performance",
    fact: "ammo / bullet type",
    status: "normalized",
    normalizedField: "weaponPerformance.ammo / bulletType",
    source: "MrLar weapon.ammo, bullet_type",
    shape: "structured",
    optimizerSafe: true,
    priority: "medium",
    note: "raw numeric ids, kept UNLABELLED — the source does not name them",
    present: (e) => e.weaponPerformance?.bulletType != null,
  },
  {
    category: "weapon performance",
    fact: "barrage reference (special attack)",
    status: "normalized",
    normalizedField: "weaponPerformance.barrageIds / rawRefs",
    source: "MrLar weapon.barrage_id → barrages.json",
    shape: "structured",
    optimizerSafe: true,
    priority: "medium",
    note: "REFERENCE only. Barrages (barrages.json, 1137) are NOT resolved into math yet",
    present: (e) => (e.weaponPerformance?.barrageIds.length ?? 0) > 0,
  },
  {
    category: "weapon performance",
    fact: "weapon buff / on-hit effect text",
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar weapon.buffs[]",
    shape: "prose",
    optimizerSafe: false,
    priority: "low",
    note: "human-readable effect strings (burn/flood chance). Prose, not structured",
    present: (e, c) => arr(weaponOf(c, e)?.["buffs"]),
  },
  {
    category: "weapon performance",
    fact: "raw game weapon_property table",
    status: "missing",
    normalizedField: null,
    source: "raw-EN ShareCfg/weapon_property.json is a 2-byte STUB",
    shape: "none",
    optimizerSafe: false,
    priority: "low",
    note: "the game's own weapon table is absent; MrLar `weapon` already carries the resolved values, so this is not blocking",
    present: NEVER,
  },

  /* -- aircraft (NORMALIZED from MrLar aircraft weapon + armaments) ------- */
  {
    category: "aircraft",
    fact: "plane HP / HP growth",
    status: "normalized",
    normalizedField: "aircraftPerformance.planeStats.hp / hpGrowth",
    source: "MrLar weapon.hp[], weapon.hp_growth[]",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "per-enhance series; plane survivability. SOURCE FACT, no airstrike math",
    present: (e) => (e.aircraftPerformance?.planeStats.hp?.length ?? 0) > 0,
  },
  {
    category: "aircraft",
    fact: "plane speed / dodge / crash damage",
    status: "normalized",
    normalizedField: "aircraftPerformance.planeStats.{speed,dodge,dodgeLimit,crashDamage}",
    source: "MrLar weapon.speed, dodge, dodge_limit, crash_dmg",
    shape: "structured",
    optimizerSafe: true,
    priority: "medium",
    note: "scalar flight performance + collision damage",
    present: (e) => e.aircraftPerformance?.planeStats.crashDamage != null,
  },
  {
    category: "aircraft",
    fact: "plane payload (bombs / torpedoes / guns)",
    status: "normalized",
    normalizedField: "aircraftPerformance.armaments[]",
    source: "MrLar armaments[]",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "each munition kept as a fact (kind/damage/count/armor_mod/barrage ref). kind derived from source weapon_type; not combined into airstrike math",
    present: (e) => (e.aircraftPerformance?.armaments.length ?? 0) > 0,
  },
  {
    category: "aircraft",
    fact: "interceptor availability",
    status: "normalized",
    normalizedField: "aircraftPerformance.interceptor",
    source: "MrLar weapon.is_interceptor + intercept_count/reload",
    shape: "structured",
    optimizerSafe: true,
    priority: "low",
    note: "availability + count + reload series. The rare int_* fields (dodge/speed) are NOT modelled",
    present: (e) => e.aircraftPerformance?.interceptor.available === true,
  },

  /* -- skills / effects -------------------------------------------------- */
  {
    category: "skills / effects",
    fact: "equipment skill ids",
    status: "normalized",
    normalizedField: "skillIds",
    source: "MrLar skills[]",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "ids only (into skills.json). Sparse — most gear has none",
    present: (e) => e.skillIds.length > 0,
  },
  {
    category: "skills / effects",
    fact: "equipment skill MEANING",
    status: "upstream-only",
    normalizedField: null,
    source: "skills.json (shared) + Fernando skill/equipment_skill desc",
    shape: "mixed",
    optimizerSafe: false,
    priority: "medium",
    note: "magnitudes structured in skills.json; activation/target remain prose (see docs/skill-data-audit.md)",
    present: (e, c) => {
      const s = mr(c, e)?.["skills"];
      return arr(s) || obj(c.fernando.get(e.id)?.["skill"]);
    },
  },
  {
    category: "skills / effects",
    fact: "per-skill level progression",
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar skill_levels",
    shape: "structured",
    optimizerSafe: false,
    priority: "low",
    note: "RARE — only a couple of items carry it",
    present: (e, c) => arr(mr(c, e)?.["skill_levels"]),
  },

  /* -- upgrade / acquisition -------------------------------------------- */
  {
    category: "upgrade / acquisition",
    fact: "enhancement upgrade cost",
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar equip_upgrade_cost.json",
    shape: "structured",
    optimizerSafe: false,
    priority: "medium",
    note: "coins + item amounts per enhance step. Structured, joined by equipment id",
    present: (e, c) => c.upgradeCost.has(e.id),
  },
  {
    category: "upgrade / acquisition",
    fact: "gear-lab craft / upgrade path",
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar gear_lab.json + equip_drops.lab_from/lab_to",
    shape: "structured",
    optimizerSafe: false,
    priority: "medium",
    note: "from→to recipes + cost; raw-EN equip_upgrade_data corroborates",
    present: (e, c) => {
      const d = c.drops.get(e.id);
      return arr(d?.["lab_from"]) || arr(d?.["lab_to"]);
    },
  },
  {
    category: "upgrade / acquisition",
    fact: "acquisition source (drop locations)",
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar equip_drops.locations[]",
    shape: "prose",
    optimizerSafe: false,
    priority: "medium",
    note: "PROSE location strings ('Collection Reward', map names). Usable as a label, not a rule",
    present: (e, c) => arr(c.drops.get(e.id)?.["locations"]),
  },
  {
    category: "upgrade / acquisition",
    fact: "research / blueprint source",
    status: "missing",
    normalizedField: null,
    source: "none (no equipment research table locally)",
    shape: "none",
    optimizerSafe: false,
    priority: "low",
    note: "no local source states which gear comes from research/PR",
    present: NEVER,
  },

  /* -- assets ------------------------------------------------------------ */
  {
    category: "assets",
    fact: "icon reference",
    status: "normalized",
    normalizedField: "iconRef",
    source: "MrLar icon",
    shape: "structured",
    optimizerSafe: true,
    priority: "low",
    note: "a key, not an image",
    present: (e) => typeof e.iconRef === "string" && e.iconRef.length > 0,
  },
  {
    category: "assets",
    fact: "icon URL reference (asset catalog)",
    status: "normalized",
    normalizedField: "(assets/equipment.json)",
    source: "asset catalog",
    shape: "structured",
    optimizerSafe: true,
    priority: "low",
    note: "REFERENCES ONLY. No game asset is ever committed",
    present: (e, c) => c.assets.has(e.id),
  },
];

/* ---------------------------------------------------------------------------
 * Dossiers.
 * ------------------------------------------------------------------------- */

export interface Dossier {
  readonly role: string;
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly rarity: string;
  /** Normalized AND populated for this item. */
  readonly known: readonly string[];
  /** In a local upstream source, not on the normalized record. */
  readonly upstreamOnly: readonly string[];
  /** Absent from every local source. */
  readonly missing: readonly string[];
  /** Normalized, but not set for THIS item (e.g. a gun has no plane HP). */
  readonly notApplicable: readonly string[];
  /** One line on why the gaps matter to a future fit engine. */
  readonly scoringRelevance: string;
}

/**
 * One item per weapon/gear role, picked BY RULE from the live corpus — the type
 * filter plus the lowest canonical id — so the dossiers are reproducible and a
 * corpus change shows up as a different item, never a stale hand-picked name.
 */
const DOSSIER_ROLES: ReadonlyArray<{
  role: string;
  pick: (e: Equipment) => boolean;
  relevance: string;
}> = [
  {
    role: "DD gun",
    pick: (e) => e.type.code === "dd_gun",
    relevance: "DPS from weapon.damage×count÷reload×coefficient×armor_mod — all upstream-only",
  },
  {
    role: "CL gun",
    pick: (e) => e.type.code === "cl_gun",
    relevance: "same firing model; armor_mod decides HE-vs-AP fit per target",
  },
  {
    role: "BB gun",
    pick: (e) => e.type.code === "bb_gun",
    relevance: "main-gun burst; barrage_id + coefficient dominate, both upstream-only",
  },
  {
    role: "torpedo",
    pick: (e) => e.type.code === "torpedo",
    relevance: "spread_angle (prose) + barrage pattern + armor_mod vs heavy; performance upstream-only",
  },
  {
    role: "AA gun",
    pick: (e) => e.type.code === "aa_gun",
    relevance: "AA value is weapon.stat='aa'; range + damage upstream-only",
  },
  {
    role: "fighter",
    pick: (e) => e.type.code === "fighter",
    relevance: "plane hp/speed + interceptor stats upstream-only; air-control value not derivable from normalized data",
  },
  {
    role: "torpedo / dive bomber",
    pick: (e) => e.type.code === "torpedo_bomber" || e.type.code === "dive_bomber",
    relevance: "value is the armaments[] payload (bombs/torps) — entirely upstream-only",
  },
  {
    role: "auxiliary",
    pick: (e) => e.type.code === "auxiliary",
    relevance: "pure stat gear — stats[].values are NORMALIZED; this role is largely scorable today",
  },
  {
    role: "submarine torpedo",
    pick: (e) => e.type.code === "submarine_torpedo",
    relevance: "sub weapon; ammo/spread/barrage upstream-only",
  },
];

function buildDossier(
  role: string,
  relevance: string,
  e: Equipment,
  c: Corpus,
): Dossier {
  const known: string[] = [];
  const upstreamOnly: string[] = [];
  const missing: string[] = [];
  const notApplicable: string[] = [];

  for (const spec of FACTS) {
    const has = spec.present(e, c);
    switch (spec.status) {
      case "normalized":
        (has ? known : notApplicable).push(spec.fact);
        break;
      case "upstream-only":
        (has ? upstreamOnly : notApplicable).push(spec.fact);
        break;
      case "missing":
        missing.push(spec.fact);
        break;
    }
  }

  return {
    role,
    id: e.id,
    name: e.names.en ?? "(unnamed)",
    type: e.type.code,
    rarity: e.rarity.code,
    known,
    upstreamOnly,
    missing,
    notApplicable,
    scoringRelevance: relevance,
  };
}

/** Augments overlap the equipment model but are a distinct record type. */
export interface AugmentDossier {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly rarity: string;
  readonly maxLevel: number;
  readonly statCodes: readonly string[];
  readonly skillUpgrades: number;
  readonly craftable: boolean;
  readonly note: string;
}

/* ---------------------------------------------------------------------------
 * Coverage sub-reports.
 * ------------------------------------------------------------------------- */

export interface EnhancementCoverage {
  readonly itemsWithStats: number;
  /** items where every stat line's values.length === maxLevel+1. */
  readonly valuesAlignedToCap: number;
  readonly valuesMisaligned: number;
  /** stat code -> items granting it. */
  readonly byStatCode: Readonly<Record<string, number>>;
  /** maxLevel -> item count. */
  readonly capDistribution: Readonly<Record<string, number>>;
  /** Items whose stat block carries a percent value (expected zero). */
  readonly percentStatItems: number;
}

export interface WeaponCoverage {
  /** MrLar rows carrying a non-null `weapon` object. */
  readonly mrlarWithWeapon: number;
  /** Normalized items whose `hasWeapon` is true. */
  readonly normalizedHasWeapon: number;
  /** Normalized items carrying a `weaponPerformance` block (non-aircraft weapons). */
  readonly normalizedWithPerformance: number;
  /** Of those, how many carry each normalized field. */
  readonly normalizedFieldCoverage: Readonly<Record<string, number>>;
  /** Normalized records whose `weaponPerformance.warnings` is non-empty. */
  readonly normalizedWithWarnings: number;
  /** Per weapon field: how many weapon-bearing items carry it. */
  readonly fieldPresence: Readonly<Record<string, number>>;
  /** weapon.damage arrays whose length === maxLevel+1 (enhancement-aligned). */
  readonly damageAlignedToEnhancement: number;
  readonly damageArraysTotal: number;
  /** Whether the raw game weapon table is present or a stub. */
  readonly rawWeaponTableStub: boolean;
}

export interface AircraftCoverage {
  readonly mrlarAircraft: number;
  readonly normalizedHasAircraft: number;
  readonly withArmaments: number;
  readonly withPlaneHp: number;
  readonly withInterceptor: number;
  /** distinct armament (payload) weapon_type ids seen. */
  readonly payloadWeaponTypes: readonly number[];
  /** Normalized items carrying an `aircraftPerformance` block. */
  readonly normalizedWithPerformance: number;
  /** aircraft with each derived armament kind. */
  readonly withGun: number;
  readonly withBomb: number;
  readonly withTorpedo: number;
  readonly withRocket: number;
  readonly totalArmaments: number;
  /** armaments whose kind could not be derived (weapon_type unmapped). */
  readonly unknownKindArmaments: number;
  /** records/armaments carrying a normalization warning. */
  readonly normalizedWithWarnings: number;
}

export interface CompatibilityCoverage {
  readonly withEquippableMain: number;
  readonly withEquippableSub: number;
  readonly withHullRestriction: number;
  readonly withBothMainAndSub: number;
  /** type code -> item count. */
  readonly typeDistribution: Readonly<Record<string, number>>;
}

export interface AcquisitionCoverage {
  readonly withUpgradeCost: number;
  readonly withDropLocations: number;
  readonly withLabLinks: number;
  readonly gearLabRecipes: number;
  readonly barrageRecords: number;
  readonly itemsReferencingBarrage: number;
}

/**
 * Equipment skill / special-effect coverage — how far the skill RESOLVER gets.
 *
 * Measured by running `getEquipmentEffectSummary` over the corpus, so it reports
 * what a consumer would actually see: every equipment skill resolves, but none
 * carries an accepted effect and none is in the ship-derived coverage ledger, so
 * they are prose-only today.
 */
export interface SkillEffectCoverage {
  readonly withSkillIds: number;
  readonly totalSkillRefs: number;
  readonly distinctSkillIds: number;
  readonly resolvedRefs: number;
  readonly unresolvedRefs: number;
  readonly withMultipleSkillIds: number;
  /** Distinct equipment skill ids also used by a ship (shared skills). */
  readonly sharedWithShips: number;
  readonly equipmentOnlySkillIds: number;
  readonly withAcceptedEffects: number;
  readonly withDeferredKnown: number;
  readonly withUnclassified: number;
  /** Items whose skills resolve but are prose-only / not modelled. */
  readonly proseOnly: number;
  /** confidence -> item count, over items that HAVE skills. */
  readonly confidenceDistribution: Readonly<Record<string, number>>;
  /** Augment skill-upgrade refs — a SEPARATE model, reported out of scope. */
  readonly augmentSkillRefs: number;
  readonly augmentSkillRefsResolved: number;
  readonly coverageLedgerAvailable: boolean;
}

/**
 * The personal inventory model, summarized from the schema (NOT from account
 * data — no `.local/` file is read).
 */
export interface InventoryModel {
  readonly physicalCopyModel: string;
  readonly copyIdentity: string;
  readonly enhancementField: string;
  readonly assignmentModel: string;
  readonly uniquenessInvariants: readonly string[];
  readonly compatibilityRules: readonly string[];
  readonly storesMasterData: string;
}

/* ---------------------------------------------------------------------------
 * The audit.
 * ------------------------------------------------------------------------- */

export interface EquipmentAudit {
  readonly sources: readonly SourceFile[];
  readonly totalEquipment: number;
  readonly totalAugments: number;
  readonly facts: readonly EquipmentFact[];
  readonly byStatus: Readonly<Record<FactStatus, number>>;
  readonly upstreamCoverage: Readonly<Record<string, number>>;
  readonly enhancement: EnhancementCoverage;
  readonly weapon: WeaponCoverage;
  readonly aircraft: AircraftCoverage;
  readonly compatibility: CompatibilityCoverage;
  readonly acquisition: AcquisitionCoverage;
  readonly skillEffects: SkillEffectCoverage;
  readonly inventoryModel: InventoryModel;
  readonly dossiers: readonly Dossier[];
  readonly augmentDossier: AugmentDossier | null;
}

function bump(counter: Record<string, number>, key: string): void {
  counter[key] = (counter[key] ?? 0) + 1;
}

const PERCENT_STAT_TOKENS = new Set<string>(); // equipment stat codes are all flat; kept for an explicit probe.

function buildEnhancementCoverage(equipment: readonly Equipment[]): EnhancementCoverage {
  const byStatCode: Record<string, number> = {};
  const capDistribution: Record<string, number> = {};
  let itemsWithStats = 0;
  let aligned = 0;
  let misaligned = 0;
  let percentStatItems = 0;

  for (const e of equipment) {
    bump(capDistribution, String(e.maxLevel));
    if (e.stats.length === 0) continue;
    itemsWithStats += 1;
    const allAligned = e.stats.every((s) => s.values.length === e.maxLevel + 1);
    if (allAligned) aligned += 1;
    else misaligned += 1;
    for (const s of e.stats) {
      bump(byStatCode, s.stat);
      if (PERCENT_STAT_TOKENS.has(s.stat)) percentStatItems += 1;
    }
  }

  return {
    itemsWithStats,
    valuesAlignedToCap: aligned,
    valuesMisaligned: misaligned,
    byStatCode: Object.fromEntries(
      Object.entries(byStatCode).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    ),
    capDistribution: Object.fromEntries(
      Object.entries(capDistribution).sort((a, b) => Number(a[0]) - Number(b[0])),
    ),
    percentStatItems,
  };
}

const WEAPON_FIELDS = [
  "damage",
  "reload",
  "coefficient",
  "armor_mod",
  "count",
  "ammo",
  "range",
  "spread_angle",
  "bullet_type",
  "barrage_id",
  "buffs",
  "volley_info",
] as const;

function buildWeaponCoverage(equipment: readonly Equipment[], c: Corpus): WeaponCoverage {
  const fieldPresence: Record<string, number> = {};
  let mrlarWithWeapon = 0;
  let damageAligned = 0;
  let damageTotal = 0;

  for (const e of equipment) {
    const w = weaponOf(c, e);
    if (w === null) continue;
    mrlarWithWeapon += 1;
    for (const f of WEAPON_FIELDS) {
      const v = w[f];
      const present = Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined && v !== "";
      if (present) bump(fieldPresence, f);
    }
    const dmg = w["damage"];
    if (Array.isArray(dmg) && dmg.length > 0) {
      damageTotal += 1;
      if (dmg.length === e.maxLevel + 1) damageAligned += 1;
    }
  }

  const withPerf = equipment.filter((e) => e.weaponPerformance !== undefined);
  const perfHas = (pick: (wp: NonNullable<Equipment["weaponPerformance"]>) => boolean): number =>
    withPerf.filter((e) => pick(e.weaponPerformance!)).length;

  return {
    mrlarWithWeapon,
    normalizedHasWeapon: equipment.filter((e) => e.hasWeapon).length,
    normalizedWithPerformance: withPerf.length,
    normalizedFieldCoverage: {
      damage: perfHas((w) => (w.damage?.length ?? 0) > 0),
      reload: perfHas((w) => (w.reload?.length ?? 0) > 0),
      coefficient: perfHas((w) => (w.coefficient?.length ?? 0) > 0),
      count: perfHas((w) => w.count !== null),
      range: perfHas((w) => w.range !== null),
      armorModifiers: perfHas((w) => w.armorModifiers !== null),
      ammo: perfHas((w) => w.ammo !== null),
      bulletType: perfHas((w) => w.bulletType !== null),
      barrageIds: perfHas((w) => w.barrageIds.length > 0),
      aligned: perfHas((w) => w.aligned),
    },
    normalizedWithWarnings: perfHas((w) => w.warnings.length > 0),
    fieldPresence: Object.fromEntries(
      WEAPON_FIELDS.map((f) => [f, fieldPresence[f] ?? 0]),
    ),
    damageAlignedToEnhancement: damageAligned,
    damageArraysTotal: damageTotal,
    rawWeaponTableStub: c.weaponPropertyStub,
  };
}

function buildAircraftCoverage(equipment: readonly Equipment[], c: Corpus): AircraftCoverage {
  const payloadTypes = new Set<number>();
  let mrlarAircraft = 0;
  let withArmaments = 0;
  let withPlaneHp = 0;
  let withInterceptor = 0;

  for (const e of equipment) {
    const w = weaponOf(c, e);
    if (w?.["aircraft"] === true) mrlarAircraft += 1;
    if (arr(w?.["hp"])) withPlaneHp += 1;
    if (w?.["is_interceptor"] === true) withInterceptor += 1;
    const arm = armamentsOf(c, e);
    if (arm.length > 0) {
      withArmaments += 1;
      for (const a of arm) {
        if (obj(a) && num(a["weapon_type"])) payloadTypes.add(a["weapon_type"]);
      }
    }
  }

  const withPerf = equipment.filter((e) => e.aircraftPerformance !== undefined);
  const hasKind = (k: string) =>
    withPerf.filter((e) => e.aircraftPerformance!.armaments.some((a) => a.kind === k)).length;
  let totalArmaments = 0;
  let unknownKind = 0;
  let warned = 0;
  for (const e of withPerf) {
    const ap = e.aircraftPerformance!;
    if (ap.warnings.length > 0) warned += 1;
    for (const a of ap.armaments) {
      totalArmaments += 1;
      if (a.kind === "unknown") unknownKind += 1;
      if (a.warnings.length > 0) warned += 1;
    }
  }

  return {
    mrlarAircraft,
    normalizedHasAircraft: equipment.filter((e) => e.hasAircraft).length,
    withArmaments,
    withPlaneHp,
    withInterceptor,
    payloadWeaponTypes: [...payloadTypes].sort((a, b) => a - b),
    normalizedWithPerformance: withPerf.length,
    withGun: hasKind("gun"),
    withBomb: hasKind("bomb"),
    withTorpedo: hasKind("torpedo"),
    withRocket: hasKind("rocket"),
    totalArmaments,
    unknownKindArmaments: unknownKind,
    normalizedWithWarnings: warned,
  };
}

function buildCompatibilityCoverage(equipment: readonly Equipment[]): CompatibilityCoverage {
  const typeDistribution: Record<string, number> = {};
  let withMain = 0;
  let withSub = 0;
  let withRestriction = 0;
  let withBoth = 0;

  for (const e of equipment) {
    bump(typeDistribution, e.type.code);
    const m = e.equippableMain.length > 0;
    const s = e.equippableSub.length > 0;
    if (m) withMain += 1;
    if (s) withSub += 1;
    if (m && s) withBoth += 1;
    if (e.hullRestriction.length > 0) withRestriction += 1;
  }

  return {
    withEquippableMain: withMain,
    withEquippableSub: withSub,
    withHullRestriction: withRestriction,
    withBothMainAndSub: withBoth,
    typeDistribution: Object.fromEntries(
      Object.entries(typeDistribution).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    ),
  };
}

function buildAcquisitionCoverage(equipment: readonly Equipment[], c: Corpus): AcquisitionCoverage {
  let withUpgradeCost = 0;
  let withDropLocations = 0;
  let withLabLinks = 0;
  let itemsReferencingBarrage = 0;

  for (const e of equipment) {
    if (c.upgradeCost.has(e.id)) withUpgradeCost += 1;
    const d = c.drops.get(e.id);
    if (arr(d?.["locations"])) withDropLocations += 1;
    if (arr(d?.["lab_from"]) || arr(d?.["lab_to"])) withLabLinks += 1;
    if (num(weaponOf(c, e)?.["barrage_id"])) itemsReferencingBarrage += 1;
  }

  return {
    withUpgradeCost,
    withDropLocations,
    withLabLinks,
    gearLabRecipes: c.gearLab,
    barrageRecords: c.barrages,
    itemsReferencingBarrage,
  };
}

function buildSkillEffectCoverage(
  equipment: readonly Equipment[],
  skills: readonly Skill[],
  ledger: readonly SkillCoverageEntry[] | null,
  augments: readonly Augment[],
  ships: readonly Ship[],
): SkillEffectCoverage {
  const skillIndex = new Map(skills.map((s) => [s.id, s]));
  const coverageIndex = buildEffectCoverageIndex(ledger);
  const shipSkillIds = new Set(ships.flatMap((s) => s.skillIds.map(String)));

  const withSkills = equipment.filter((e) => e.skillIds.length > 0);
  const distinct = new Set(equipment.flatMap((e) => e.skillIds.map(String)));
  const confidenceDistribution: Record<string, number> = {};
  let totalRefs = 0;
  let resolvedRefs = 0;
  let unresolvedRefs = 0;
  let withAccepted = 0;
  let withDeferred = 0;
  let withUnclassified = 0;
  let proseOnly = 0;

  for (const e of equipment) {
    for (const id of e.skillIds.map(String)) {
      totalRefs += 1;
      if (skillIndex.has(id)) resolvedRefs += 1;
      else unresolvedRefs += 1;
    }
    if (e.skillIds.length === 0) continue;
    const summary = getEquipmentEffectSummaryIndexed(e, skillIndex, coverageIndex, ledger !== null);
    bump(confidenceDistribution, summary.coverageConfidence);
    if (summary.acceptedEffects.length > 0) withAccepted += 1;
    if (summary.deferredKnownCount > 0) withDeferred += 1;
    if (summary.unclassifiedCount > 0) withUnclassified += 1;
    if (
      summary.acceptedEffects.length === 0 &&
      summary.unresolvedSkillIds.length === 0 &&
      summary.deferredKnownCount === 0 &&
      summary.unclassifiedCount === 0
    ) {
      proseOnly += 1;
    }
  }

  const augmentRefs = augments.flatMap((a) =>
    a.skillUpgrades.flatMap((u) => [u.replace, u.with]).filter((x): x is number => x !== null),
  );
  const augmentRefStrings = augmentRefs.map(String);

  return {
    withSkillIds: withSkills.length,
    totalSkillRefs: totalRefs,
    distinctSkillIds: distinct.size,
    resolvedRefs,
    unresolvedRefs,
    withMultipleSkillIds: withSkills.filter((e) => e.skillIds.length > 1).length,
    sharedWithShips: [...distinct].filter((id) => shipSkillIds.has(id)).length,
    equipmentOnlySkillIds: [...distinct].filter((id) => !shipSkillIds.has(id)).length,
    withAcceptedEffects: withAccepted,
    withDeferredKnown: withDeferred,
    withUnclassified: withUnclassified,
    proseOnly,
    confidenceDistribution,
    augmentSkillRefs: augmentRefStrings.length,
    augmentSkillRefsResolved: augmentRefStrings.filter((id) => skillIndex.has(id)).length,
    coverageLedgerAvailable: ledger !== null,
  };
}

/** Fixed, code-derived description of the inventory model. No account read. */
const INVENTORY_MODEL: InventoryModel = {
  physicalCopyModel:
    "Inventory is a list of PHYSICAL COPIES, not a quantity on a master record. Three Twin 410mm guns at +10/+6/+0 are three separate records.",
  copyIdentity: "EquipmentCopy.copyId — a stable, user-created identity per physical copy.",
  enhancementField:
    "EquipmentCopy.enhancement — integer from +0, capped at master maxLevel (enforced in service.ts). NOT a fixed +10/+13.",
  assignmentModel:
    "EquipmentAssignment = (copyId, shipId, slotId). Ship/equipment names, stats, icons are resolved from master data at display time, never stored.",
  uniquenessInvariants: [
    "a copyId appears in at most ONE assignment (no copy equipped twice)",
    "a (shipId, slotId) pair holds at most ONE copy (no double-filled slot)",
  ],
  compatibilityRules: [
    "slot type allow-list (ship.equipmentSlots[].equipmentTypes)",
    "equipment hull allow-lists (equippableMain / equippableSub → placement main|sub)",
    "equipment hull exclusion list (hullRestriction)",
  ],
  storesMasterData:
    "The ONLY master info stored on a copy is equipmentId (the canonical id). Everything else resolves from current master data.",
};

export function auditEquipment(projectRoot: string): EquipmentAudit {
  const sources: SourceFile[] = SOURCE_SPECS.map((spec) => {
    const path = resolve(projectRoot, spec.rel);
    const exists = existsSync(path);
    const data = exists ? readJson(path) : null;
    return {
      label: spec.label,
      path: spec.rel,
      required: spec.required,
      exists,
      records: exists ? recordCount(data) : null,
      bytes: exists ? statSync(path).size : null,
      note: spec.note,
    };
  });

  for (const source of sources) {
    if (source.required && !source.exists) {
      throw new EquipmentAuditError(
        `required source missing: ${source.path}. Run \`npm run data:sync\` (and \`npm run data:bootstrap\` for upstream clones).`,
      );
    }
  }

  const equipmentPath = resolve(projectRoot, `${MASTER_DIR_REL}/equipment.json`);
  const equipment = z.array(Equipment).parse(JSON.parse(readFileSync(equipmentPath, "utf8")));
  if (equipment.length === 0) throw new EquipmentAuditError("normalized equipment.json is empty");

  const augmentsPath = resolve(projectRoot, `${MASTER_DIR_REL}/augments.json`);
  const augments = existsSync(augmentsPath)
    ? z.array(Augment).parse(JSON.parse(readFileSync(augmentsPath, "utf8")))
    : [];

  // Skills + the coverage ledger + ships — for the equipment skill/effect
  // resolver. All optional: a missing file degrades coverage to "unknown", it
  // never fails the audit.
  const skillsPath = resolve(projectRoot, `${MASTER_DIR_REL}/skills.json`);
  const skills = existsSync(skillsPath)
    ? z.array(Skill).parse(JSON.parse(readFileSync(skillsPath, "utf8")))
    : [];
  const shipsPath = resolve(projectRoot, `${MASTER_DIR_REL}/ships.json`);
  const ships = existsSync(shipsPath)
    ? z.array(Ship).parse(JSON.parse(readFileSync(shipsPath, "utf8")))
    : [];
  const ledgerPath = resolve(projectRoot, `${MASTER_DIR_REL}/reports/skill-effect-coverage.json`);
  const ledger: SkillCoverageEntry[] | null = existsSync(ledgerPath)
    ? (z
        .object({
          entries: z.array(
            z
              .object({
                skillId: z.string(),
                disposition: z.enum(["accepted", "deferred-known", "unclassified"]),
              })
              .loose(),
          ),
        })
        .parse(JSON.parse(readFileSync(ledgerPath, "utf8")))
        .entries.map((e) => ({ skillId: e.skillId, disposition: e.disposition })))
    : null;

  const readRel = (rel: string): unknown => {
    const path = resolve(projectRoot, rel);
    return existsSync(path) ? readJson(path) : null;
  };
  const countRel = (rel: string): number => recordCount(readRel(rel)) ?? 0;

  const weaponPropPath = resolve(
    projectRoot,
    "external/azur-lane-tools-data/EN/ShareCfg/weapon_property.json",
  );
  const weaponPropertyStub =
    !existsSync(weaponPropPath) || (recordCount(readJson(weaponPropPath)) ?? 0) === 0;

  const corpus: Corpus = {
    equipment,
    augments,
    mrlar: indexById(readRel("external/mrlar-azur-lane-data/data/equipments.json")),
    fernando: indexByObjectKey(readRel("external/fernando-azur-lane/equipment.json")),
    upgradeCost: indexKeyed(readRel("external/mrlar-azur-lane-data/data/equip_upgrade_cost.json")),
    drops: indexById(readRel("external/mrlar-azur-lane-data/data/equip_drops.json")),
    gearLab: countRel("external/mrlar-azur-lane-data/data/gear_lab.json"),
    barrages: countRel("external/mrlar-azur-lane-data/data/barrages.json"),
    assets: indexById(readRel("data/generated/assets/equipment.json"), "equipmentId"),
    weaponPropertyStub,
  };

  const facts: EquipmentFact[] = FACTS.map((spec) => {
    const coverage = equipment.filter((e) => spec.present(e, corpus)).length;
    return {
      category: spec.category,
      fact: spec.fact,
      status: spec.status,
      coverage,
      coveragePercent: Math.round((coverage / equipment.length) * 1000) / 10,
      normalizedField: spec.normalizedField,
      source: spec.source,
      shape: spec.shape,
      optimizerSafe: spec.optimizerSafe,
      priority: spec.priority,
      note: spec.note,
    };
  });

  const byStatus: Record<FactStatus, number> = {
    normalized: facts.filter((f) => f.status === "normalized").length,
    "upstream-only": facts.filter((f) => f.status === "upstream-only").length,
    missing: facts.filter((f) => f.status === "missing").length,
  };

  // Deterministic picks: the role filter minus anything an earlier role claimed,
  // then the lowest canonical id. Same corpus -> same dossiers.
  const dossiers: Dossier[] = [];
  const claimed = new Set<string>();
  for (const { role, pick, relevance } of DOSSIER_ROLES) {
    const chosen = equipment
      .filter((e) => !claimed.has(e.id) && pick(e))
      .sort((a, b) => a.id.localeCompare(b.id))[0];
    if (chosen !== undefined) {
      claimed.add(chosen.id);
      dossiers.push(buildDossier(role, relevance, chosen, corpus));
    }
  }

  const augPick = [...augments].sort((a, b) => a.id.localeCompare(b.id))[0];
  const augmentDossier: AugmentDossier | null =
    augPick === undefined
      ? null
      : {
          id: augPick.id,
          name: augPick.name,
          type: augPick.type.code,
          rarity: augPick.rarity.code,
          maxLevel: augPick.maxLevel,
          statCodes: augPick.stats.map((s) => s.stat),
          skillUpgrades: augPick.skillUpgrades.length,
          craftable: augPick.craftable,
          note: "Augments reuse the equipment stat model (stats[].values by enhancement) plus a skill-UPGRADE model (skillUpgrades: replace X with Y). No weapon object; hull match is by AugmentType.",
        };

  return {
    sources,
    totalEquipment: equipment.length,
    totalAugments: augments.length,
    facts,
    byStatus,
    upstreamCoverage: {
      mrlar: equipment.filter((e) => corpus.mrlar.has(e.id)).length,
      fernando: equipment.filter((e) => corpus.fernando.has(e.id)).length,
      upgradeCost: equipment.filter((e) => corpus.upgradeCost.has(e.id)).length,
      drops: equipment.filter((e) => corpus.drops.has(e.id)).length,
      assets: equipment.filter((e) => corpus.assets.has(e.id)).length,
    },
    enhancement: buildEnhancementCoverage(equipment),
    weapon: buildWeaponCoverage(equipment, corpus),
    aircraft: buildAircraftCoverage(equipment, corpus),
    compatibility: buildCompatibilityCoverage(equipment),
    acquisition: buildAcquisitionCoverage(equipment, corpus),
    skillEffects: buildSkillEffectCoverage(equipment, skills, ledger, augments, ships),
    inventoryModel: INVENTORY_MODEL,
    dossiers,
    augmentDossier,
  };
}

/* ---------------------------------------------------------------------------
 * Report.
 * ------------------------------------------------------------------------- */

export function formatEquipmentAudit(audit: EquipmentAudit): string {
  const out: string[] = [];
  const line = (s = "") => out.push(s);
  const dist = (d: Readonly<Record<string, number>>) =>
    Object.entries(d)
      .map(([k, v]) => `${k}: ${v}`)
      .join("  ");

  line("Equipment data inventory  [MEASUREMENT AND GAP ANALYSIS ONLY]");
  line("  No fit model, no scoring, no allocation, no recommendations.");
  line("  Local files only. No network. No account data is read.");
  line();

  line("Sources");
  for (const s of audit.sources) {
    const state = !s.exists
      ? "MISSING"
      : s.records === null
        ? "present"
        : s.records === 0
          ? "EMPTY STUB"
          : `${s.records} records`;
    line(`  ${s.exists ? " " : "!"} ${s.label.padEnd(30)} ${state.padStart(14)}`);
    line(`      ${s.path}`);
    if (s.note !== "") line(`      ${s.note}`);
  }
  line();

  line(`Equipment in master data       ${audit.totalEquipment}`);
  line(`Augments in master data        ${audit.totalAugments}`);
  line("  upstream records matched to a normalized equipment item");
  for (const [source, n] of Object.entries(audit.upstreamCoverage)) {
    const pct = Math.round((n / audit.totalEquipment) * 1000) / 10;
    line(`    ${source.padEnd(12)} ${String(n).padStart(4)} / ${audit.totalEquipment}  (${pct}%)`);
  }
  line();

  const enh = audit.enhancement;
  line("ENHANCEMENT / STAT CONTRIBUTION — NORMALIZED (and deterministic)");
  line(`  items carrying a stat block     ${enh.itemsWithStats} / ${audit.totalEquipment}`);
  line(`  values.length === maxLevel+1    ${enh.valuesAlignedToCap}  (misaligned: ${enh.valuesMisaligned})`);
  line("    -> one stat value per enhance step from +0. The stat contribution of an");
  line("       item at ANY enhancement is a structured, exact lookup TODAY.");
  line(`  enhancement cap distribution    ${dist(enh.capDistribution)}`);
  line(`  stat codes granted              ${dist(enh.byStatCode)}`);
  line(`  items with a PERCENT stat line  ${enh.percentStatItems}  (equipment stats are all flat additive)`);
  line();

  const w = audit.weapon;
  line("WEAPON PERFORMANCE — NORMALIZED (source facts, NOT DPS)");
  line(`  MrLar rows with a weapon object ${w.mrlarWithWeapon} / ${audit.totalEquipment}`);
  line(`  normalized hasWeapon boolean    ${w.normalizedHasWeapon}`);
  line(`  normalized weaponPerformance    ${w.normalizedWithPerformance}  (non-aircraft weapons)`);
  line("  normalized field coverage (over items with weaponPerformance):");
  for (const [f, n] of Object.entries(w.normalizedFieldCoverage)) {
    line(`    ${f.padEnd(16)} ${String(n).padStart(4)}`);
  }
  line(`  records with a data warning     ${w.normalizedWithWarnings}`);
  line(`  weapon.damage arrays aligned to maxLevel+1: ${w.damageAlignedToEnhancement} / ${w.damageArraysTotal}`);
  line("    -> damage/reload/coefficient are per-enhancement series; range is a");
  line("       [min,max] pair, armor_mod is labelled [light,medium,heavy], and");
  line("       barrage_id is kept as a REFERENCE. Nothing is combined into DPS.");
  line(`  raw game weapon_property table  ${w.rawWeaponTableStub ? "EMPTY STUB" : "present"}`);
  line("    The raw ShareCfg weapon table is a 2-byte stub; MrLar `weapon` carries");
  line("    the resolved firing values, which is what is normalized above.");
  line("  STILL NOT NORMALIZED: equipment skills, and weapon `buffs` /");
  line("  `spread_angle` (prose). Barrages are references only.");
  line();

  const ac = audit.aircraft;
  line("AIRCRAFT — NORMALIZED (source facts, NOT airstrike DPS)");
  line(`  MrLar aircraft-type weapon      ${ac.mrlarAircraft}`);
  line(`  normalized hasAircraft boolean  ${ac.normalizedHasAircraft}`);
  line(`  normalized aircraftPerformance  ${ac.normalizedWithPerformance}`);
  line(`  planes with an HP series        ${ac.withPlaneHp}`);
  line(`  interceptor-capable planes      ${ac.withInterceptor}`);
  line(`  planes with a payload           ${ac.withArmaments}`);
  line(`  total armaments                 ${ac.totalArmaments}`);
  line(`    by derived kind (from source weapon_type / bullet_type):`);
  line(`      planes with a gun           ${ac.withGun}`);
  line(`      planes with a bomb          ${ac.withBomb}`);
  line(`      planes with a torpedo       ${ac.withTorpedo}`);
  line(`      planes with a rocket        ${ac.withRocket}`);
  line(`    armaments of UNKNOWN kind     ${ac.unknownKindArmaments}  (weapon_type unmapped — e.g. depth charges; warned, not guessed)`);
  line(`  records/armaments with a warning ${ac.normalizedWithWarnings}`);
  line("    Each armament is kept as a FACT: kind + damage series + count +");
  line("    armor_mod + barrage REFERENCE. Nothing is combined into airstrike math.");
  line(`  payload weapon_type ids seen     ${ac.payloadWeaponTypes.join(", ")}`);
  line("  STILL NOT NORMALIZED: the rare interceptor int_* fields (dodge/speed),");
  line("  weapon `spread_angle` / `buffs` (prose), and equipment skills.");
  line();

  const cmp = audit.compatibility;
  line("COMPATIBILITY — NORMALIZED");
  line(`  items with equippableMain       ${cmp.withEquippableMain}`);
  line(`  items with equippableSub        ${cmp.withEquippableSub}`);
  line(`  items with both main + sub      ${cmp.withBothMainAndSub}`);
  line(`  items with a hull restriction   ${cmp.withHullRestriction}`);
  line("  Slot fit is fully modelled: item.type vs ship.equipmentSlots[].equipmentTypes,");
  line("  plus the equipment's own hull allow/exclusion lists (see compatibility.ts).");
  line(`  type distribution               ${dist(cmp.typeDistribution)}`);
  line();

  const acq = audit.acquisition;
  line("UPGRADE / ACQUISITION — UPSTREAM-ONLY");
  line(`  items with enhancement cost     ${acq.withUpgradeCost}  (MrLar equip_upgrade_cost: coins + items per step)`);
  line(`  items with drop locations       ${acq.withDropLocations}  (prose location strings)`);
  line(`  items with gear-lab links       ${acq.withLabLinks}`);
  line(`  gear-lab recipes                ${acq.gearLabRecipes}  (MrLar gear_lab.json)`);
  line(`  barrage records                 ${acq.barrageRecords}  (MrLar barrages.json)`);
  line(`  items referencing a barrage     ${acq.itemsReferencingBarrage}`);
  line();

  const se = audit.skillEffects;
  line("EQUIPMENT SKILLS / EFFECTS — RESOLVED (prose), effects NOT modelled");
  line(`  coverage ledger available       ${se.coverageLedgerAvailable ? "yes" : "NO"}`);
  line(`  items with skillIds             ${se.withSkillIds} / ${audit.totalEquipment}`);
  line(`  total skill refs                ${se.totalSkillRefs}  (distinct ${se.distinctSkillIds})`);
  line(`  resolved / unresolved refs      ${se.resolvedRefs} / ${se.unresolvedRefs}`);
  line(`  items with >1 skillId           ${se.withMultipleSkillIds}`);
  line(`  distinct ids shared with ships  ${se.sharedWithShips}`);
  line(`  equipment-only skill ids        ${se.equipmentOnlySkillIds}`);
  line(`  items with ACCEPTED effects     ${se.withAcceptedEffects}`);
  line(`  items with deferred-known cov   ${se.withDeferredKnown}`);
  line(`  items with unclassified cov     ${se.withUnclassified}`);
  line(`  items PROSE-ONLY (not modelled) ${se.proseOnly}`);
  line(`  confidence over items w/ skills ${dist(se.confidenceDistribution)}`);
  line("    Equipment skills RESOLVE to normalized skills (name/type/description/");
  line("    parameters), but none carry an accepted inferred effect and none are in");
  line("    the ship-derived coverage ledger — so their effect text is real but NOT");
  line("    modelled and NEVER scored. 'No accepted effect' is not 'no effect'.");
  line(`  augment skill-upgrade refs      ${se.augmentSkillRefs} (resolved ${se.augmentSkillRefsResolved})  <- SEPARATE augment model, out of scope for the equipment resolver`);
  line();

  const im = audit.inventoryModel;
  line("PERSONAL INVENTORY MODEL  (from schema; no account data read)");
  line(`  ${im.physicalCopyModel}`);
  line(`  identity     : ${im.copyIdentity}`);
  line(`  enhancement  : ${im.enhancementField}`);
  line(`  assignment   : ${im.assignmentModel}`);
  line("  invariants   :");
  for (const inv of im.uniquenessInvariants) line(`    - ${inv}`);
  line("  compatibility:");
  for (const r of im.compatibilityRules) line(`    - ${r}`);
  line(`  master data  : ${im.storesMasterData}`);
  line();

  line("Fact inventory");
  line(
    `  normalized ${audit.byStatus.normalized}  |  upstream-only ${audit.byStatus["upstream-only"]}  |  missing ${audit.byStatus.missing}`,
  );
  line();
  const categories = [...new Set(audit.facts.map((f) => f.category))];
  for (const category of categories) {
    line(`  ${category.toUpperCase()}`);
    for (const f of audit.facts.filter((x) => x.category === category)) {
      const tag =
        f.status === "normalized" ? "[N]" : f.status === "upstream-only" ? "[U]" : "[ ]";
      const safe = f.optimizerSafe ? "safe" : "UNSAFE";
      line(
        `    ${tag} ${f.fact.padEnd(42)} ${String(f.coverage).padStart(4)}/${audit.totalEquipment} (${String(f.coveragePercent).padStart(5)}%)  ${f.priority.padEnd(6)} ${f.shape.padEnd(10)} ${safe}`,
      );
      if (f.normalizedField !== null) line(`        field : ${f.normalizedField}`);
      line(`        source: ${f.source}`);
      if (f.note !== "") line(`        note  : ${f.note}`);
    }
    line();
  }
  line("  [N] normalized   [U] upstream-only, NOT normalized   [ ] missing everywhere");
  line("  'UNSAFE' = do not feed to a fit engine as-is (prose, unresolved id, or");
  line("  not yet normalized). It is not a claim the data is wrong.");
  line();

  line("Equipment dossiers  (picked BY RULE from the live corpus: the type filter");
  line("               plus the lowest canonical id — never by memory)");
  line();
  for (const d of audit.dossiers) {
    line(`  ${d.role.toUpperCase()}  —  ${d.name}  [${d.id}]`);
    line(`    ${d.type} · ${d.rarity}`);
    line(`    KNOWN (normalized, populated): ${d.known.length}`);
    line(`    UPSTREAM, NOT NORMALIZED: ${d.upstreamOnly.length}`);
    for (const f of d.upstreamOnly) line(`      - ${f}`);
    line(`    MISSING FROM EVERY LOCAL SOURCE: ${d.missing.length}`);
    for (const f of d.missing) line(`      - ${f}`);
    line(`    relevance: ${d.scoringRelevance}`);
    line();
  }
  if (audit.augmentDossier !== null) {
    const a = audit.augmentDossier;
    line(`  AUGMENT  —  ${a.name}  [${a.id}]`);
    line(`    ${a.type} · ${a.rarity} · cap +${a.maxLevel}`);
    line(`    stat codes: ${a.statCodes.join(", ") || "(none)"}`);
    line(`    skill upgrades: ${a.skillUpgrades}   craftable: ${a.craftable}`);
    line(`    note: ${a.note}`);
    line();
  }

  line("Gap ranking — by usefulness to a FUTURE Equipment Fit / Allocation Engine");
  for (const priority of ["high", "medium", "low"] as const) {
    const gaps = audit.facts.filter((f) => f.status !== "normalized" && f.priority === priority);
    const unsafe = audit.facts.filter(
      (f) => f.status === "normalized" && !f.optimizerSafe && f.priority === priority,
    );
    line(`  ${priority.toUpperCase()}`);
    for (const f of unsafe) line(`    (normalized but UNSAFE) ${f.fact}`);
    for (const f of gaps) line(`    ${f.status === "upstream-only" ? "[U]" : "[ ]"} ${f.fact}`);
    line();
  }

  line("Recommended next slices — SMALL, and in this order (NOT implemented here)");
  line();
  line("  DONE: equipment stat-contribution model, Equipment Fit Engine v0 (stat-fit +");
  line("        compatibility), NON-AIRCRAFT weapon performance (weaponPerformance), and");
  line("        AIRCRAFT performance (aircraftPerformance) — all source facts, no DPS.");
  line();
  line("  1. Equipment Fit Engine v1 that CONSUMES weaponPerformance + aircraftPerformance.");
  line("     The fit engine is still stat-fit only; wire in damage/reload/armor modifiers");
  line("     and payload via getEquipmentWeaponPerformanceAtLevel() /");
  line("     getEquipmentAircraftPerformanceAtLevel() — WITHOUT inventing a DPS formula.");
  line();
  line("  2. Normalize equipment SKILLS / special effects, or run a stage enemy-data");
  line("     audit so armor modifiers can be matched to content armor classes.");
  line();
  line("  Deliberately NOT next: reverse-engineering DPS / airstrike formulas. The inputs");
  line("  now exist (weaponPerformance, aircraftPerformance), but the exact damage");
  line("  expressions are game rules that must be SOURCED, not curve-fitted.");
  line();

  return out.join("\n");
}
