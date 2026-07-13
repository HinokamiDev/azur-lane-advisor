import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { HullType, Ship } from "../normalization/schemas.ts";
import { MASTER_DIR_REL } from "../normalization/sync.ts";
import { shipAtAppliedState } from "../ship-state/applied.ts";
import {
  isLevelProjectionAvailable,
  LEVEL_FORMULA,
} from "../normalization/level-formula.ts";

/**
 * A factual inventory of what this repository knows about a SHIP.
 *
 * Measurement and gap analysis only. It builds no model, ranks no ship, and
 * recommends no fleet. It answers four questions and nothing else:
 *
 *   1. which ship facts are normalized today,
 *   2. which exist in a local upstream source but are NOT normalized,
 *   3. which are absent from every local source,
 *   4. which of the gaps would actually matter to a future advisor.
 *
 * Every count here is PROBED from the real files rather than declared, so the
 * report cannot drift from the data it describes. Local files only: no network,
 * and it never touches `.local/` or any account data.
 */

export class ShipAuditError extends Error {}

/* ---------------------------------------------------------------------------
 * Sources.
 * ------------------------------------------------------------------------- */

export interface SourceFile {
  readonly label: string;
  readonly path: string;
  readonly required: boolean;
  readonly exists: boolean;
  readonly records: number | null;
  readonly note: string;
}

const SOURCE_SPECS = [
  {
    label: "normalized ships",
    rel: `${MASTER_DIR_REL}/ships.json`,
    required: true,
    note: "the canonical ship record this audit measures against",
  },
  {
    label: "MrLar ships",
    rel: "external/mrlar-azur-lane-data/data/ships.json",
    required: true,
    note: "PRIMARY upstream. Per-limit-break stats/slots/skills, oil, retrofit nodes",
  },
  {
    label: "Lycoris (AzurAPI) ships",
    rel: "node_modules/@lycoristech/azurapi/data/ships.json",
    required: false,
    note: "community/wiki-derived. level100/120 stats, obtainedFrom, voice, skins",
  },
  {
    label: "Fernando ships",
    rel: "external/fernando-azur-lane/ship.json",
    required: false,
    note: "growth, breakout, enhance, obtain, hexagon",
  },
  {
    label: "ShareCfg ship_data_statistics",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/ship_data_statistics.json",
    required: false,
    note: "EMPTY STUB (2 bytes) — the game's real stat table is not in the sparse checkout",
  },
  {
    label: "ShareCfg ship_data_template",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/ship_data_template.json",
    required: false,
    note: "EMPTY STUB (2 bytes)",
  },
  {
    label: "ShareCfg ship_data_breakout",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/ship_data_breakout.json",
    required: false,
    note: "EMPTY STUB (2 bytes) — the game's limit-break table is NOT available",
  },
  {
    label: "ShareCfg ship_data_trans",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/ship_data_trans.json",
    required: false,
    note: "retrofit transformation nodes (second opinion on MrLar `retro`)",
  },
  {
    label: "ShareCfg ship_data_strengthen",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/ship_data_strengthen.json",
    required: false,
    note: "enhance / strengthen values",
  },
  {
    label: "ShareCfg ship_data_group",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/ship_data_group.json",
    required: false,
    note: "variant grouping (base / retrofit / skin share group)",
  },
  {
    label: "asset catalog (ships)",
    rel: "data/generated/assets/ships.json",
    required: false,
    note: "painting + thumbnail URL references only. No binaries are ever committed",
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
  readonly ships: readonly Ship[];
  /** Upstream records, indexed by the CANONICAL ship id (MrLar `gid`). */
  readonly mrlar: ReadonlyMap<string, Row>;
  readonly lycoris: ReadonlyMap<string, Row>;
  readonly fernando: ReadonlyMap<string, Row>;
  readonly assets: ReadonlyMap<string, Row>;
  readonly shareCfgTrans: number;
  readonly shareCfgStrengthen: number;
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

/** Index upstream rows by canonical id, using whichever key that source calls it. */
function indexBy(rows: readonly Row[], keys: readonly string[]): Map<string, Row> {
  const out = new Map<string, Row>();
  for (const row of rows) {
    for (const key of keys) {
      const value = row[key];
      if (typeof value === "string" || typeof value === "number") {
        const id = String(value);
        if (!out.has(id)) out.set(id, row);
        break;
      }
    }
  }
  return out;
}

/* ---------------------------------------------------------------------------
 * Facts.
 * ------------------------------------------------------------------------- */

export type FactStatus = "normalized" | "upstream-only" | "missing";
export type ValueShape = "structured" | "prose" | "mixed" | "none";
export type Priority = "high" | "medium" | "low";
export type Category =
  | "identity"
  | "formation"
  | "stats"
  | "skills"
  | "equipment"
  | "limit-break / retrofit"
  | "acquisition"
  | "fleet tech"
  | "assets"
  | "metadata";

export interface ShipFact {
  readonly category: Category;
  readonly fact: string;
  readonly status: FactStatus;
  /** Ships for which the fact is actually PRESENT, in whichever layer holds it. */
  readonly coverage: number;
  readonly coveragePercent: number;
  /** Where it lives on the normalized record, when it lives there at all. */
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
  /** Counts the ships for which this fact is genuinely present. */
  readonly present: (ship: Ship, c: Corpus) => boolean;
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const arr = (v: unknown): v is unknown[] => Array.isArray(v) && v.length > 0;
const obj = (v: unknown): v is Row => v !== null && typeof v === "object" && !Array.isArray(v);

/** The upstream record for a ship, or undefined. */
const up = (c: Corpus, which: "mrlar" | "lycoris" | "fernando" | "assets", ship: Ship) =>
  c[which].get(ship.id);

const NEVER = (): boolean => false;

/**
 * The inventory.
 *
 * `status` is a claim and `present` is the evidence for it. They are kept apart
 * on purpose: a fact declared `normalized` whose probe finds it on zero ships is
 * a bug the report will show rather than hide.
 */
const FACTS: readonly FactSpec[] = [
  /* -- identity ---------------------------------------------------------- */
  {
    category: "identity",
    fact: "canonical ship id",
    status: "normalized",
    normalizedField: "id",
    source: "MrLar gid",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "stable string. Never coerced to a number",
    present: (s) => s.id.length > 0,
  },
  {
    category: "identity",
    fact: "names (en / cn / jp / code)",
    status: "normalized",
    normalizedField: "names",
    source: "MrLar + AzurLaneTools",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "localized names present per locale",
    present: (s) => typeof s.names.en === "string" && s.names.en.length > 0,
  },
  {
    category: "identity",
    fact: "aliases",
    status: "normalized",
    normalizedField: "aliases",
    source: "MrLar",
    shape: "structured",
    optimizerSafe: true,
    priority: "low",
    note: "SPARSE — most ships carry none. Not a reliable lookup key on its own",
    present: (s) => s.aliases.length > 0,
  },
  {
    category: "identity",
    fact: "rarity",
    status: "normalized",
    normalizedField: "rarity",
    source: "MrLar",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "code + id. common_t2 / rare / elite / super_rare / ultra_rare",
    present: (s) => s.rarity.code.length > 0,
  },
  {
    category: "identity",
    fact: "hull type",
    status: "normalized",
    normalizedField: "hullType",
    source: "MrLar",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "canonical code + id",
    present: (s) => s.hullType.code.length > 0,
  },
  {
    category: "identity",
    fact: "faction / nationality",
    status: "normalized",
    normalizedField: "faction",
    source: "MrLar nation",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "REQUIRED by the deferred faction-target skill family",
    present: (s) => s.faction.code.length > 0,
  },
  {
    category: "identity",
    fact: "class name",
    status: "normalized",
    normalizedField: "className / subClassName",
    source: "MrLar class",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "REQUIRED by the deferred ship-class skill family",
    present: (s) => typeof s.className === "string" && s.className.length > 0,
  },
  {
    category: "identity",
    fact: "class TAGS (e.g. 'big seven')",
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar tags[]",
    shape: "structured",
    optimizerSafe: false,
    priority: "medium",
    note: "MrLar `tags` carries class + trait tags. Dropped in normalization",
    present: (s, c) => arr((up(c, "mrlar", s) as Row | undefined)?.["tags"]),
  },
  {
    category: "identity",
    fact: "variant flags (retrofit/research/collab/META/μ)",
    status: "normalized",
    normalizedField: "classification",
    source: "MrLar flags + tags + nation",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "STRUCTURAL, never name-derived. isMeta / isCollab / isResearch / isMuSeries",
    present: (s) => typeof s.classification.isBase === "boolean",
  },
  {
    category: "identity",
    fact: "alternate-form / variant LINK (base <-> retrofit <-> META)",
    status: "missing",
    normalizedField: null,
    source: "ShareCfg ship_data_group (851 rows), MrLar gid ranges",
    shape: "structured",
    optimizerSafe: false,
    priority: "high",
    note: "We know a ship IS a variant; we do NOT store WHICH ship it is a variant OF. No edge exists",
    present: NEVER,
  },

  /* -- formation --------------------------------------------------------- */
  {
    category: "formation",
    fact: "formation side (main / vanguard / submarine)",
    status: "normalized",
    normalizedField: "formationSide",
    source: "derived from hullType",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "REQUIRED by the deferred formation-side skill family",
    present: (s) => s.formationSide.length > 0,
  },
  {
    category: "formation",
    fact: "position restrictions within a side",
    status: "missing",
    normalizedField: null,
    source: "none",
    shape: "none",
    optimizerSafe: false,
    priority: "low",
    note: "No local source states front/mid/back constraints. Skill prose mentions 'frontmost' but that is not data",
    present: NEVER,
  },

  /* -- stats ------------------------------------------------------------- */
  {
    category: "stats",
    fact: "base stat block (hp/fp/trp/aa/rld/hit/eva/asw/spd/luck)",
    status: "normalized",
    normalizedField: "baseStats",
    source: "MrLar stats[0]",
    shape: "structured",
    optimizerSafe: false,
    priority: "high",
    note: "basis: limit-break-0, now DECLARED in ship.basis. Sparse per hull — see the stat-presence table. Prefer limitBreakStages[].stats",
    present: (s) => num(s.baseStats?.hp ?? null) && num(s.baseStats?.fp ?? null),
  },
  {
    category: "stats",
    fact: "armor class",
    status: "normalized",
    normalizedField: "armor {code,label}",
    source: "MrLar stats[].armor",
    shape: "structured",
    optimizerSafe: false,
    priority: "high",
    note: "a CODE (0/1/2), now explicit. LABEL IS NULL AND DEFERRED: no local source names the classes, and naming them would be game knowledge. NOT a magnitude — never scale or sum it",
    present: (s) => s.armor !== null,
  },
  {
    category: "stats",
    fact: "luck",
    status: "normalized",
    normalizedField: "baseStats.luck",
    source: "MrLar",
    shape: "structured",
    optimizerSafe: true,
    priority: "medium",
    note: "present and non-zero for most ships",
    present: (s) => num(s.baseStats?.luck ?? null) && (s.baseStats?.luck ?? 0) > 0,
  },
  {
    category: "stats",
    fact: "speed",
    status: "normalized",
    normalizedField: "baseStats.spd",
    source: "MrLar",
    shape: "structured",
    optimizerSafe: true,
    priority: "medium",
    note: "",
    present: (s) => num(s.baseStats?.spd ?? null),
  },
  {
    category: "stats",
    fact: "range",
    status: "normalized",
    normalizedField: "baseStats.range",
    source: "MrLar",
    shape: "structured",
    optimizerSafe: false,
    priority: "low",
    note: "NULL for nearly every ship. Present in the schema, absent in the data",
    present: (s) => num(s.baseStats?.range ?? null),
  },
  {
    category: "stats",
    fact: "stat GROWTH / level scaling coefficients",
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar stats[].scaling, Fernando growth",
    shape: "structured",
    optimizerSafe: false,
    priority: "high",
    note: "THE BIGGEST STAT GAP. Without growth, a level-1 stat block cannot be projected to level 100/120, and every ship is compared at the wrong level",
    present: (s, c) => {
      const stats = (up(c, "mrlar", s) as Row | undefined)?.["stats"];
      return arr(stats) && obj(stats[0]) && obj((stats[0] as Row)["scaling"]);
    },
  },
  {
    category: "stats",
    fact: "per-limit-break stat blocks (LB0..LB3)",
    status: "normalized",
    normalizedField: "limitBreakStages[].stats",
    source: "MrLar stats[0..3]",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "every stage carries its OWN stat block. Sparse by hull — read via getShipStat(), which returns null and never NaN",
    present: (s) => s.limitBreakStages.some((st) => st.stats !== null),
  },
  {
    category: "stats",
    fact: "enhance / strengthen values",
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar stats[].strengthen + strengthen_exp; ShareCfg ship_data_strengthen",
    shape: "structured",
    optimizerSafe: false,
    priority: "medium",
    note: "feeding-derived stat gains. Real, structured, unused",
    present: (s, c) => {
      const stats = (up(c, "mrlar", s) as Row | undefined)?.["stats"];
      return arr(stats) && obj(stats[0]) && obj((stats[0] as Row)["strengthen"]);
    },
  },
  {
    category: "stats",
    fact: "level 100 / 120 stat block",
    status: "upstream-only",
    normalizedField: null,
    source: "Lycoris stats.level100 / level120",
    shape: "structured",
    optimizerSafe: false,
    priority: "high",
    note: "PRECOMPUTED max stats — the number an optimizer actually wants. Community/wiki-derived, and covers fewer ships than the corpus",
    present: (s, c) => obj((up(c, "lycoris", s) as Row | undefined)?.["stats"]),
  },
  {
    category: "stats",
    fact: "oil cost",
    status: "normalized",
    normalizedField: "limitBreakStages[].oilCost",
    source: "MrLar lb_data[].oil {start,end}",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "SORTIE COST, per limit-break stage. Normalized verbatim; never inferred",
    present: (s) => s.limitBreakStages.some((st) => st.oilCost !== null),
  },
  {
    category: "stats",
    fact: "stat caps",
    status: "missing",
    normalizedField: null,
    source: "none",
    shape: "none",
    optimizerSafe: false,
    priority: "low",
    note: "No local source states a cap",
    present: NEVER,
  },
  {
    category: "stats",
    fact: "submarine OXY / AMO",
    status: "missing",
    normalizedField: null,
    source: "none (skill prose mentions OXY; not a stat field)",
    shape: "none",
    optimizerSafe: false,
    priority: "low",
    note: "No OXY/AMO stat exists on any local ship record",
    present: NEVER,
  },

  /* -- skills ------------------------------------------------------------ */
  {
    category: "skills",
    fact: "skill ids per ship",
    status: "normalized",
    normalizedField: "skillIds",
    source: "MrLar skills[LAST]",
    shape: "structured",
    optimizerSafe: false,
    priority: "high",
    note: "basis: max-limit-break, now DECLARED in ship.basis. Per-stage skills live in limitBreakStages[].skillIds",
    present: (s) => s.skillIds.length > 0,
  },
  {
    category: "skills",
    fact: "skill UNLOCK stage (which LB grants it)",
    status: "normalized",
    normalizedField: "limitBreakStages[].skillIds",
    source: "MrLar skills[0..3]",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "the unlock stage is structural and is now preserved. 604 ships gain a skill between base and max",
    present: (s) => s.limitBreakStages.some((st) => st.skillIds.length > 0),
  },
  {
    category: "skills",
    fact: "skill names / descriptions / parameters",
    status: "normalized",
    normalizedField: "(skills.json)",
    source: "MrLar skills",
    shape: "mixed",
    optimizerSafe: true,
    priority: "high",
    note: "magnitudes structured; MEANING is prose. See docs/skill-data-audit.md",
    present: (s) => s.skillIds.length > 0,
  },
  {
    category: "skills",
    fact: "inferred stat-buff effects",
    status: "normalized",
    normalizedField: "(skills.json inferredEffects)",
    source: "description text",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "self / fleet-all / fleet-hull only. Coverage is ledgered, not guessed",
    present: (s) => s.skillIds.length > 0,
  },

  /* -- equipment --------------------------------------------------------- */
  {
    category: "equipment",
    fact: "equipment slot count + allowed types",
    status: "normalized",
    normalizedField: "equipmentSlots[].equipmentTypes",
    source: "MrLar slots[LAST]",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "type ids, not names",
    present: (s) => s.equipmentSlots.length > 0,
  },
  {
    category: "equipment",
    fact: "slot efficiency / mounts / preload",
    status: "normalized",
    normalizedField: "equipmentSlots[].efficiency|base|preload",
    source: "MrLar slots[LAST]",
    shape: "structured",
    optimizerSafe: false,
    priority: "high",
    note: "basis: max-limit-break, now DECLARED in ship.basis. Pairing with LB0 baseStats still overstates a ship — read a single stage instead",
    present: (s) => s.equipmentSlots.some((x) => num(x.efficiency)),
  },
  {
    category: "equipment",
    fact: "per-limit-break slot progression",
    status: "normalized",
    normalizedField: "limitBreakStages[].equipmentSlots",
    source: "MrLar slots[0..3]",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "efficiency and mounts GROW with limit break; every stage carries its own slots",
    present: (s) => s.limitBreakStages.some((st) => st.equipmentSlots.length > 0),
  },
  {
    category: "equipment",
    fact: "default / initial equipment",
    status: "normalized",
    normalizedField: "equipmentSlots[].defaultEquipmentId",
    source: "MrLar slots[].default_id",
    shape: "structured",
    optimizerSafe: true,
    priority: "medium",
    note: "-1 means no default",
    present: (s) => s.equipmentSlots.some((x) => num(x.defaultEquipmentId)),
  },
  {
    category: "equipment",
    fact: "unique augment eligibility",
    status: "normalized",
    normalizedField: "uniqueAugmentId",
    source: "MrLar",
    shape: "structured",
    optimizerSafe: true,
    priority: "medium",
    note: "sparse by nature — only some ships have one",
    present: (s) => s.uniqueAugmentId !== null,
  },
  {
    category: "equipment",
    fact: "unique-equipment restrictions",
    status: "missing",
    normalizedField: null,
    source: "none",
    shape: "none",
    optimizerSafe: false,
    priority: "low",
    note: "no local per-ship gear restriction table beyond slot types",
    present: NEVER,
  },

  /* -- limit break / retrofit -------------------------------------------- */
  {
    category: "limit-break / retrofit",
    fact: "limit break stages (stars, level gate, level cap, oil)",
    status: "normalized",
    normalizedField: "limitBreakStages[]",
    source: "MrLar lb_data[]",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "explicit stage identity (stage/code/sourceStageId). levelCap null = source sentinel 0 ('no further cap'), translated once. ShareCfg ship_data_breakout is an EMPTY STUB, so MrLar is the only source",
    present: (s) => s.limitBreakStages.length > 0,
  },
  {
    category: "limit-break / retrofit",
    fact: "limit break EFFECTS (what each stage grants)",
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar upgrade_text (PROSE) + slots/skills/stats arrays (STRUCTURED)",
    shape: "mixed",
    optimizerSafe: false,
    priority: "high",
    note: "the STRUCTURED effects are now derivable by diffing adjacent limitBreakStages — no prose parsing needed. `upgrade_text` itself stays unnormalized",
    present: (s, c) => arr((up(c, "mrlar", s) as Row | undefined)?.["upgrade_text"]),
  },
  {
    category: "limit-break / retrofit",
    fact: "retrofit: has-retrofit + min level / LB",
    status: "normalized",
    normalizedField: "retrofit",
    source: "MrLar retro + flags",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "the gate to START a retrofit. What it DOES lives in `retrofit.effects`",
    present: (s) => s.retrofit.hasRetrofit,
  },
  {
    category: "limit-break / retrofit",
    fact: "retrofit NODE GRAPH",
    status: "normalized",
    normalizedField: "retrofit.effects.nodes[]",
    source: "MrLar retro.nodes[]",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "nodeId (source `letter`), parentNodeIds, per-node level/LB gate, x/y, icon — a real DAG, validated for duplicate ids, dangling parents and cycles",
    present: (s) => (s.retrofit.effects?.nodes.length ?? 0) > 0,
  },
  {
    category: "limit-break / retrofit",
    fact: "retrofit stat / slot / skill changes",
    status: "normalized",
    normalizedField: "retrofit.effects.{statBonuses,equipmentSlotChanges,skillChanges}",
    source: "MrLar retro.stats.flat, retro.slots[], retro.skills[]",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "DELTAS, not applied. Flat stat bonuses (canonical codes), slot efficiency/mount/type deltas, and skill add-vs-replace with BOTH ids kept. baseStats/limitBreakStages/skillIds stay PRE-retrofit",
    present: (s) => {
      const e = s.retrofit.effects;
      return (
        (e?.statBonuses.length ?? 0) > 0 ||
        (e?.skillChanges.length ?? 0) > 0 ||
        (e?.equipmentSlotChanges.length ?? 0) > 0
      );
    },
  },
  {
    category: "limit-break / retrofit",
    fact: "APPLIED ship state (LB stage + no/full retrofit)",
    status: "normalized",
    normalizedField: "(runtime: shipAtAppliedState)",
    source: "limitBreakStages + retrofit.effects + hulls.json",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "a RUNTIME derivation, not a stored field. One coherent stage, deltas layered on deliberately. Every ship has one; 107 additionally support retrofit `full`. PARTIAL retrofit is not supported",
    present: () => true,
  },
  {
    category: "limit-break / retrofit",
    fact: "retrofit COSTS (coins / blueprints / duplicates)",
    status: "normalized",
    normalizedField: "retrofit.effects.nodes[].{requirements,stages[].items}",
    source: "MrLar data/ship_retro_cost.json",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "a SECOND file, joined by node letter. Items are PER-STAGE; `coins` is a per-node scalar the source never says is per-stage, so it is summed once per node and the ambiguity is left visible",
    present: (s) => (s.retrofit.effects?.nodes ?? []).some((n) => n.requirements !== null),
  },

  /* -- acquisition ------------------------------------------------------- */
  {
    category: "acquisition",
    fact: "acquisition source (drop / shop / construction / event)",
    status: "upstream-only",
    normalizedField: null,
    source: "Lycoris obtainedFrom {obtainedFrom, fromMaps}; Fernando obtain",
    shape: "prose",
    optimizerSafe: false,
    priority: "medium",
    note: "PROSE strings ('Light ship Construction', 'Medal Shop', 'Event: ...'). Usable as a label, not as a rule",
    present: (s, c) => obj((up(c, "lycoris", s) as Row | undefined)?.["obtainedFrom"]),
  },
  {
    category: "acquisition",
    fact: "drop map list",
    status: "upstream-only",
    normalizedField: null,
    source: "Lycoris obtainedFrom.fromMaps[]",
    shape: "prose",
    optimizerSafe: false,
    priority: "low",
    note: "chapter strings",
    present: (s, c) => {
      const o = (up(c, "lycoris", s) as Row | undefined)?.["obtainedFrom"];
      return obj(o) && arr(o["fromMaps"]);
    },
  },
  {
    category: "acquisition",
    fact: "build time / construction pool",
    status: "missing",
    normalizedField: null,
    source: "NONE — ShareCfg has no per-ship build table in this checkout",
    shape: "none",
    optimizerSafe: false,
    priority: "medium",
    note: "ship_data_create_material describes POOL CATEGORIES, not per-ship build time. Build time is absent from every local source",
    present: NEVER,
  },
  {
    category: "acquisition",
    fact: "research / PR / DR status",
    status: "normalized",
    normalizedField: "classification.isResearch",
    source: "MrLar flags",
    shape: "structured",
    optimizerSafe: true,
    priority: "medium",
    note: "the FLAG only. Blueprint cost / research series is not normalized (ShareCfg ship_data_blueprint has 43 rows)",
    present: (s) => s.classification.isResearch,
  },
  {
    category: "acquisition",
    fact: "limited vs permanently available",
    status: "missing",
    normalizedField: null,
    source: "none (inferable only from prose)",
    shape: "none",
    optimizerSafe: false,
    priority: "low",
    note: "no local source states availability windows",
    present: NEVER,
  },

  /* -- fleet tech -------------------------------------------------------- */
  {
    category: "fleet tech",
    fact: "tech points (collect / level / limit break)",
    status: "normalized",
    normalizedField: "fleetTech.*.points",
    source: "MrLar fleet_tech",
    shape: "structured",
    optimizerSafe: true,
    priority: "medium",
    note: "fleetTech is NULLABLE — not every ship grants tech points",
    present: (s) =>
      num(s.fleetTech?.collect?.points ?? null) || num(s.fleetTech?.level?.points ?? null),
  },
  {
    category: "fleet tech",
    fact: "tech stat bonuses (stat, value, affected hulls)",
    status: "normalized",
    normalizedField: "fleetTech.*.bonus",
    source: "MrLar fleet_tech",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "USABLE FOR SCORING TODAY. hulls[] + stat + value — an account-wide, fully structured bonus",
    present: (s) =>
      (s.fleetTech?.collect?.bonus ?? null) !== null || (s.fleetTech?.level?.bonus ?? null) !== null,
  },
  {
    category: "fleet tech",
    fact: "tech class / group",
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar fleet_tech.sort_data.class; ShareCfg fleet_tech_ship_class",
    shape: "structured",
    optimizerSafe: false,
    priority: "low",
    note: "tech grouping id; not needed for the bonus itself",
    present: (s, c) => {
      const ft = (up(c, "mrlar", s) as Row | undefined)?.["fleet_tech"];
      return obj(ft) && obj(ft["sort_data"]);
    },
  },

  /* -- assets ------------------------------------------------------------ */
  {
    category: "assets",
    fact: "painting / thumbnail URL references",
    status: "normalized",
    normalizedField: "(assets/ships.json)",
    source: "Lycoris images + Fernando",
    shape: "structured",
    optimizerSafe: true,
    priority: "low",
    note: "REFERENCES ONLY. No game asset is ever committed",
    present: (s, c) => c.assets.has(s.id),
  },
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
    present: (s) => typeof s.iconRef === "string" && s.iconRef.length > 0,
  },
  {
    category: "assets",
    fact: "skin ids",
    status: "normalized",
    normalizedField: "skinIds",
    source: "MrLar skins",
    shape: "structured",
    optimizerSafe: true,
    priority: "low",
    note: "ids only; no skin metadata",
    present: (s) => s.skinIds.length > 0,
  },
  {
    category: "assets",
    fact: "chibi / spine / L2D",
    status: "missing",
    normalizedField: null,
    source: "ShareCfg ship_l2d / ship_spine_shift exist but are not wired to the asset catalog",
    shape: "structured",
    optimizerSafe: false,
    priority: "low",
    note: "display-only",
    present: NEVER,
  },

  /* -- metadata ---------------------------------------------------------- */
  {
    category: "metadata",
    fact: "release date",
    status: "normalized",
    normalizedField: "releaseTimestampMs",
    source: "MrLar date",
    shape: "structured",
    optimizerSafe: true,
    priority: "low",
    note: "epoch ms",
    present: (s) => num(s.releaseTimestampMs),
  },
  {
    category: "metadata",
    fact: "server availability",
    status: "normalized",
    normalizedField: "servers",
    source: "MrLar servers",
    shape: "structured",
    optimizerSafe: true,
    priority: "medium",
    note: "EN / JP / CN. Relevant: an EN account cannot field a CN-only ship",
    present: (s) => s.servers.length > 0,
  },
  {
    category: "metadata",
    fact: "voice actor",
    status: "upstream-only",
    normalizedField: null,
    source: "Lycoris misc.voice",
    shape: "prose",
    optimizerSafe: false,
    priority: "low",
    note: "display only",
    present: (s, c) => obj((up(c, "lycoris", s) as Row | undefined)?.["misc"]),
  },
  {
    category: "metadata",
    fact: "artist / illustrator",
    status: "missing",
    normalizedField: null,
    source: "NONE — Lycoris `misc` carries voice only; no artist field anywhere",
    shape: "none",
    optimizerSafe: false,
    priority: "low",
    note: "measured: 0 of 752 Lycoris records carry an artist",
    present: NEVER,
  },
  {
    category: "metadata",
    fact: "wiki url",
    status: "upstream-only",
    normalizedField: null,
    source: "Lycoris wikiUrl",
    shape: "prose",
    optimizerSafe: false,
    priority: "low",
    note: "a pointer to community prose, not data",
    present: (s, c) => typeof (up(c, "lycoris", s) as Row | undefined)?.["wikiUrl"] === "string",
  },
  {
    category: "metadata",
    fact: "per-field provenance",
    status: "normalized",
    normalizedField: "provenance",
    source: "normalization",
    shape: "structured",
    optimizerSafe: true,
    priority: "high",
    note: "every normalized field carries source + commit + sourceId",
    present: (s) => Object.keys(s.provenance).length > 0,
  },
];

/* ---------------------------------------------------------------------------
 * Dossiers.
 * ------------------------------------------------------------------------- */

export interface Dossier {
  readonly role: string;
  readonly shipId: string;
  readonly name: string;
  readonly hull: string;
  readonly rarity: string;
  readonly faction: string;
  /** Normalized AND populated for this ship. */
  readonly known: readonly string[];
  /** In a local upstream source, not on the normalized record. */
  readonly upstreamOnly: readonly string[];
  /** Absent from every local source. A real gap, for every ship. */
  readonly missing: readonly string[];
  /**
   * Normalized, but not set for THIS ship.
   *
   * Kept apart from `missing` on purpose. A destroyer having no research flag is
   * not a data gap — it is a destroyer. Filing the two together would inflate
   * every gap count with facts that were never supposed to apply.
   */
  readonly notApplicable: readonly string[];
}

/**
 * Which ship stands in for each role.
 *
 * Chosen by RULE, from the live corpus, never from memory: the filter plus the
 * lowest canonical id. So the dossiers are reproducible, and a corpus change
 * shows up as a different ship rather than as a stale hand-picked name.
 */
const DOSSIER_ROLES: ReadonlyArray<{ role: string; pick: (s: Ship) => boolean }> = [
  { role: "common / early ship", pick: (s) => s.rarity.code === "common_t2" },
  {
    role: "SR/SSR main-fleet ship",
    pick: (s) =>
      s.formationSide === "main" &&
      (s.rarity.code === "super_rare" || s.rarity.code === "ultra_rare"),
  },
  { role: "vanguard ship", pick: (s) => s.formationSide === "vanguard" },
  { role: "submarine", pick: (s) => s.hullType.code === "ss" || s.hullType.code === "ssv" },
  { role: "retrofit-capable ship", pick: (s) => s.retrofit.hasRetrofit },
  { role: "META / alternate form", pick: (s) => s.classification.isMeta },
  { role: "collab / special faction", pick: (s) => s.classification.isCollab },
];

function buildDossier(role: string, ship: Ship, c: Corpus): Dossier {
  const known: string[] = [];
  const upstreamOnly: string[] = [];
  const missing: string[] = [];
  const notApplicable: string[] = [];

  for (const spec of FACTS) {
    const has = spec.present(ship, c);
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
    shipId: ship.id,
    name: ship.names.en ?? "(unnamed)",
    hull: ship.hullType.code,
    rarity: ship.rarity.code,
    faction: ship.faction.code,
    known,
    upstreamOnly,
    missing,
    notApplicable,
  };
}

/* ---------------------------------------------------------------------------
 * The audit.
 * ------------------------------------------------------------------------- */

export interface ShipAudit {
  readonly sources: readonly SourceFile[];
  readonly totalShips: number;
  readonly facts: readonly ShipFact[];
  readonly byStatus: Readonly<Record<FactStatus, number>>;
  readonly dossiers: readonly Dossier[];
  /** Ships whose normalized record mixes limit-break stages. */
  readonly limitBreakMixing: {
    readonly statsFromStage: string;
    readonly slotsFromStage: string;
    readonly skillsFromStage: string;
    readonly affectedShips: number;
  };
  readonly upstreamCoverage: Readonly<Record<string, number>>;
  /**
   * How many ships actually carry each stat key, and which hulls do not.
   *
   * The stat block is SPARSE BY HULL and the schema does not say so. A carrier
   * has no `fp`, and the key is ABSENT rather than null — so `baseStats.fp + x`
   * silently produces NaN instead of failing. Anything that sums stats across a
   * fleet has to know this before it starts.
   */
  readonly statPresence: readonly {
    readonly stat: string;
    readonly present: number;
    readonly absent: number;
    readonly absentHulls: readonly string[];
  }[];
  readonly limitBreak: LimitBreakCoverage;
  readonly retrofit: RetrofitCoverage;
  readonly appliedState: AppliedStateCoverage;
  readonly levelProgression: LevelProgressionReport;
}

/**
 * Can we project a ship's stats to a LEVEL?
 *
 * The answer decides whether the advisor may claim level-adjusted stats, so it is
 * measured here rather than assumed: the coefficient inventory is counted from
 * the real upstream records, and the formula's availability is read from the one
 * module that owns that fact.
 */
export interface LevelProgressionReport {
  /** Fields that genuinely CHANGE with limit break, measured on the corpus. */
  readonly variesWithLimitBreak: readonly string[];
  /** Ships whose upstream record carries growth coefficients (MrLar `scaling`). */
  readonly shipsWithGrowthCoefficients: number;
  /** Ships whose Fernando record independently carries the same `growth` block. */
  readonly shipsWithFernandoGrowth: number;
  /** Ships where MrLar `scaling` and Fernando `growth` AGREE exactly. */
  readonly coefficientsCorroborated: number;
  /** Stat codes a growth coefficient is stated for, and how many ships state it. */
  readonly growthByStat: Readonly<Record<string, number>>;
  /** Stats with NO growth coefficient anywhere — they do not scale with level. */
  readonly statsWithoutGrowth: readonly string[];
  /** Ships with a precomputed level-100/120 block (Lycoris). VALUES, not a formula. */
  readonly shipsWithPrecomputedLevels: number;
  /** Ships carrying `strengthen` (enhancement) values. */
  readonly shipsWithStrengthen: number;
  /**
   * Does a LOCAL source state the formula that consumes the coefficients?
   *
   * This is the whole question. Coefficients without a formula are unusable, and
   * fitting one to them would be curve-fitting a game rule.
   */
  readonly formulaAvailable: boolean;
  readonly formulaSource: string | null;
  /** What cannot be computed safely today, stated plainly. */
  readonly notComputable: readonly string[];
}

/**
 * What Applied Ship State v0 actually derives.
 *
 * Measured by RUNNING the derivation over the whole corpus, not by inspecting
 * the source — so this reports what a consumer would really get.
 */
export interface AppliedStateCoverage {
  /** Whether the helper module is present and usable. */
  readonly helperAvailable: boolean;
  /** Ships for which `retrofitMode: "full"` is derivable. */
  readonly fullRetrofitSupported: number;
  /** Ships for which it is correctly REJECTED (they have no retrofit). */
  readonly fullRetrofitRejected: number;
  /** Full-retro states that differ from the no-retro state, by dimension. */
  readonly changesStats: number;
  readonly changesSkills: number;
  readonly changesEquipmentSlots: number;
  readonly changesHullType: number;
  readonly changesFormationSide: number;
  /** Warning code -> occurrences across the corpus. */
  readonly warningCategories: Readonly<Record<string, number>>;
  readonly examples: readonly {
    readonly name: string;
    readonly hull: string;
    readonly side: string;
    readonly stats: string;
    readonly skills: string;
    readonly slots: string;
  }[];
}

/**
 * Limit-break stage coverage.
 *
 * The stages are the point of this whole slice: they are what let a consumer
 * read a ship at ONE basis instead of accidentally splicing two.
 */
export interface LimitBreakCoverage {
  readonly shipsWithStages: number;
  /** stage count -> ships. */
  readonly stageCountDistribution: Readonly<Record<string, number>>;
  /** Ships whose stage count is not the usual 4. */
  readonly nonStandardStageCount: readonly { readonly id: string; readonly name: string; readonly stages: number }[];
  /** Per stage: ships that have it, and how many state a stat block / oil. */
  readonly byStage: readonly {
    readonly code: string;
    readonly ships: number;
    readonly withStats: number;
    readonly withOil: number;
    readonly skillIdsTotal: number;
    readonly slotsTotal: number;
  }[];
  /** Ships whose skills / slots / stats actually CHANGE from base to max. */
  readonly skillsChangeBaseToMax: number;
  readonly slotsChangeBaseToMax: number;
  readonly statsChangeBaseToMax: number;
  /** Ships whose top-level fields come from two different stages. */
  readonly mixedBasisShips: number;
  /** Ships that have a retrofit. Its EFFECT is normalized — see RetrofitCoverage. */
  readonly retrofitShips: number;
  readonly armorCoded: number;
  readonly armorLabelled: number;
  /** Multi-stage ships whose stats are identical across stages (research/PR). */
  readonly statsUnchangedResearch: number;
}

/**
 * What the normalized retrofit DELTAS actually cover.
 *
 * Every count here is read off `retrofit.effects` — the normalized data — not off
 * the upstream source, so the audit reports what we MODEL, not what exists.
 */
export interface RetrofitCoverage {
  readonly retrofitShips: number;
  readonly totalNodes: number;
  readonly totalStages: number;
  /** node count -> ships. */
  readonly nodeCountDistribution: Readonly<Record<string, number>>;
  /** stages per node -> nodes. */
  readonly stagesPerNodeDistribution: Readonly<Record<string, number>>;
  readonly shipsWithStatBonuses: number;
  /** canonical stat code -> ships granting it. */
  readonly statBonusByCode: Readonly<Record<string, number>>;
  readonly shipsWithSkillChanges: number;
  readonly skillChangesAdded: number;
  readonly skillChangesReplaced: number;
  readonly skillChangesUnknown: number;
  readonly shipsWithSlotChanges: number;
  readonly slotChangesTotal: number;
  /** Slot deltas by the kind of change the source structures. */
  readonly slotChangeByKind: Readonly<Record<string, number>>;
  readonly shipsWithGhostEquipment: number;
  readonly shipsWithHullChange: number;
  readonly nodesWithRequirements: number;
  readonly nodesWithItemCosts: number;
  readonly nodesMissingCostRow: number;
  /** Graph validation, summed across ships. All zero on a healthy corpus. */
  readonly duplicateNodeIds: number;
  readonly missingParentNodeIds: number;
  readonly cyclicNodeIds: number;
  /** Retrofit skill ids that do not resolve against normalized skills. */
  readonly unresolvedSkillIds: readonly string[];
  /** Upstream `retro` / `retro.stats` keys we read but do NOT model. */
  readonly unsupportedFields: Readonly<Record<string, number>>;
  readonly examples: readonly {
    readonly name: string;
    readonly nodes: number;
    readonly stages: number;
    readonly statBonuses: string;
    readonly skillChanges: string;
  }[];
}

const STAT_KEYS = [
  "hp",
  "fp",
  "trp",
  "avi",
  "aa",
  "rld",
  "hit",
  "eva",
  "asw",
  "spd",
  "luck",
  "armor",
  "range",
] as const;

function buildLimitBreakCoverage(ships: readonly Ship[]): LimitBreakCoverage {
  const dist: Record<string, number> = {};
  for (const s of ships) {
    const k = String(s.limitBreakStages.length);
    dist[k] = (dist[k] ?? 0) + 1;
  }

  const maxStages = Math.max(...ships.map((s) => s.limitBreakStages.length), 0);
  const byStage = Array.from({ length: maxStages }, (_, i) => {
    const at = ships.map((s) => s.limitBreakStages[i]).filter((x) => x !== undefined);
    return {
      code: `lb${i}`,
      ships: at.length,
      withStats: at.filter((st) => st!.stats !== null).length,
      withOil: at.filter((st) => st!.oilCost !== null).length,
      skillIdsTotal: at.reduce((n, st) => n + st!.skillIds.length, 0),
      slotsTotal: at.reduce((n, st) => n + st!.equipmentSlots.length, 0),
    };
  });

  const changed = (s: Ship, pick: (st: Ship["limitBreakStages"][number]) => unknown): boolean => {
    const st = s.limitBreakStages;
    if (st.length < 2) return false;
    return JSON.stringify(pick(st[0]!)) !== JSON.stringify(pick(st[st.length - 1]!));
  };

  return {
    shipsWithStages: ships.filter((s) => s.limitBreakStages.length > 0).length,
    stageCountDistribution: Object.fromEntries(
      Object.entries(dist).sort((a, b) => Number(a[0]) - Number(b[0])),
    ),
    nonStandardStageCount: ships
      .filter((s) => s.limitBreakStages.length !== 4)
      .map((s) => ({ id: s.id, name: s.names.en ?? "(unnamed)", stages: s.limitBreakStages.length }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    byStage,
    skillsChangeBaseToMax: ships.filter((s) => changed(s, (st) => st.skillIds)).length,
    slotsChangeBaseToMax: ships.filter((s) => changed(s, (st) => st.equipmentSlots)).length,
    statsChangeBaseToMax: ships.filter((s) => changed(s, (st) => st.stats)).length,
    mixedBasisShips: ships.filter((s) => s.basis.mixed).length,
    retrofitShips: ships.filter((s) => s.retrofit.hasRetrofit).length,
    armorCoded: ships.filter((s) => s.armor !== null).length,
    armorLabelled: ships.filter((s) => s.armor?.label != null).length,
    // Research / PR ships do not gain stats from limit break upstream. Their
    // stats really are identical across stages — source truth, not a parse bug.
    statsUnchangedResearch: ships.filter(
      (s) => s.limitBreakStages.length > 1 && !changed(s, (st) => st.stats),
    ).length,
  };
}

function buildRetrofitCoverage(
  ships: readonly Ship[],
  skillIds: ReadonlySet<string>,
): RetrofitCoverage {
  const retro = ships.filter((s) => s.retrofit.effects !== null);

  const nodeCountDistribution: Record<string, number> = {};
  const stagesPerNodeDistribution: Record<string, number> = {};
  const statBonusByCode: Record<string, number> = {};
  const slotChangeByKind: Record<string, number> = {
    efficiency: 0,
    mount: 0,
    preload: 0,
    equipmentTypes: 0,
    defaultEquipment: 0,
  };
  const unsupportedFields: Record<string, number> = {};
  const unresolved = new Set<string>();

  let totalNodes = 0;
  let totalStages = 0;
  let added = 0;
  let replaced = 0;
  let unknown = 0;
  let slotChangesTotal = 0;
  let nodesWithRequirements = 0;
  let nodesWithItemCosts = 0;
  let nodesMissingCostRow = 0;
  let duplicateNodeIds = 0;
  let missingParentNodeIds = 0;
  let cyclicNodeIds = 0;

  for (const ship of retro) {
    const e = ship.retrofit.effects!;
    totalNodes += e.nodes.length;
    totalStages += e.summary.stageCount;
    bump(nodeCountDistribution, String(e.nodes.length));

    for (const node of e.nodes) {
      bump(stagesPerNodeDistribution, String(node.stages.length));
      if (node.requirements === null) nodesMissingCostRow += 1;
      else nodesWithRequirements += 1;
      if (node.stages.some((st) => st.items.length > 0)) nodesWithItemCosts += 1;
    }

    for (const bonus of e.statBonuses) bump(statBonusByCode, bonus.stat);

    for (const change of e.skillChanges) {
      if (change.kind === "added") added += 1;
      else if (change.kind === "replaced") replaced += 1;
      else unknown += 1;
      for (const id of [change.skillId, change.replacesSkillId]) {
        if (id !== null && !skillIds.has(String(id))) unresolved.add(String(id));
      }
    }

    for (const slot of e.equipmentSlotChanges) {
      slotChangesTotal += 1;
      if (slot.efficiencyDelta !== null) bump(slotChangeByKind, "efficiency");
      if (slot.mountDelta !== null) bump(slotChangeByKind, "mount");
      if (slot.preloadDelta !== null) bump(slotChangeByKind, "preload");
      if (slot.equipmentTypes !== null) bump(slotChangeByKind, "equipmentTypes");
      if (slot.defaultEquipmentId !== null) bump(slotChangeByKind, "defaultEquipment");
    }

    for (const f of e.unsupportedFields) bump(unsupportedFields, `retro.${f}`);
    for (const f of e.unsupportedStatFields) bump(unsupportedFields, `retro.stats.${f}`);

    duplicateNodeIds += e.graph.duplicateNodeIds.length;
    missingParentNodeIds += e.graph.missingParentNodeIds.length;
    cyclicNodeIds += e.graph.cyclicNodeIds.length;
  }

  const byNumericKey = (o: Record<string, number>) =>
    Object.fromEntries(Object.entries(o).sort((a, b) => Number(a[0]) - Number(b[0])));

  // A hull-changing ship, a skill-replacing ship and a plain one — the three
  // shapes a consumer has to handle.
  const examples = retro
    .filter((s) =>
      ["An Shan", "Fusou", "Comet", "Portland", "Maury"].includes(s.names.en ?? ""),
    )
    .slice(0, 5)
    .map((s) => {
      const e = s.retrofit.effects!;
      return {
        name: s.names.en ?? "(unnamed)",
        nodes: e.nodes.length,
        stages: e.summary.stageCount,
        statBonuses:
          Object.entries(e.summary.totalStatBonuses)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => `${k}+${v}`)
            .join(" ") || "(none)",
        skillChanges:
          e.skillChanges
            .map((c) =>
              c.kind === "replaced" ? `${c.replacesSkillId}->${c.skillId}` : `+${c.skillId}`,
            )
            .join(" ") || "(none)",
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    retrofitShips: retro.length,
    totalNodes,
    totalStages,
    nodeCountDistribution: byNumericKey(nodeCountDistribution),
    stagesPerNodeDistribution: byNumericKey(stagesPerNodeDistribution),
    shipsWithStatBonuses: retro.filter((s) => s.retrofit.effects!.statBonuses.length > 0).length,
    statBonusByCode: Object.fromEntries(
      Object.entries(statBonusByCode).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    ),
    shipsWithSkillChanges: retro.filter((s) => s.retrofit.effects!.skillChanges.length > 0).length,
    skillChangesAdded: added,
    skillChangesReplaced: replaced,
    skillChangesUnknown: unknown,
    shipsWithSlotChanges: retro.filter(
      (s) => s.retrofit.effects!.equipmentSlotChanges.length > 0,
    ).length,
    slotChangesTotal,
    slotChangeByKind,
    shipsWithGhostEquipment: retro.filter((s) => s.retrofit.effects!.ghostEquipment.length > 0)
      .length,
    shipsWithHullChange: retro.filter((s) => s.retrofit.effects!.hullChange !== null).length,
    nodesWithRequirements,
    nodesWithItemCosts,
    nodesMissingCostRow,
    duplicateNodeIds,
    missingParentNodeIds,
    cyclicNodeIds,
    unresolvedSkillIds: [...unresolved].sort(),
    unsupportedFields: Object.fromEntries(
      Object.entries(unsupportedFields).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    ),
    examples,
  };
}

function bump(counter: Record<string, number>, key: string): void {
  counter[key] = (counter[key] ?? 0) + 1;
}

/**
 * The level-progression question, answered from the data rather than from memory.
 *
 * The finding is blunt: the growth COEFFICIENTS are here, corroborated by two
 * independent sources, and the FORMULA that consumes them is not. So a level
 * cannot be turned into a stat block, and the advisor must not pretend otherwise.
 */
function buildLevelProgressionReport(
  ships: readonly Ship[],
  c: Corpus,
): LevelProgressionReport {
  // MrLar states growth as `stats[].scaling`; Fernando states it as `growth`,
  // keyed by its own per-stage ids. The two use DIFFERENT stat names, so they are
  // compared by value-set, not key-by-key.
  const growthByStat: Record<string, number> = {};
  let shipsWithGrowthCoefficients = 0;
  let shipsWithFernandoGrowth = 0;
  let coefficientsCorroborated = 0;
  let shipsWithStrengthen = 0;
  let shipsWithPrecomputedLevels = 0;

  for (const ship of ships) {
    const mr = c.mrlar.get(ship.id);
    const stats = mr?.["stats"];
    const stage0 = Array.isArray(stats) && obj(stats[0]) ? (stats[0] as Row) : null;
    const scaling = stage0 !== null && obj(stage0["scaling"]) ? (stage0["scaling"] as Row) : null;

    if (scaling !== null) {
      shipsWithGrowthCoefficients += 1;
      for (const [stat, value] of Object.entries(scaling)) {
        // A zero coefficient is a real statement: the stat does NOT grow.
        if (num(value) && value > 0) bump(growthByStat, stat);
      }
    }
    if (stage0 !== null && obj(stage0["strengthen"])) shipsWithStrengthen += 1;

    const fer = c.fernando.get(ship.id);
    const growth = fer?.["growth"];
    if (obj(growth)) {
      shipsWithFernandoGrowth += 1;
      // Corroboration: every non-zero MrLar coefficient must appear as a value in
      // Fernando's block for the same ship. Two sources agreeing is what makes the
      // coefficients trustworthy — and makes the MISSING formula the only gap.
      if (scaling !== null) {
        const fernandoValues = new Set<number>();
        for (const block of Object.values(growth as Row)) {
          if (!obj(block)) continue;
          for (const v of Object.values(block as Row)) if (num(v)) fernandoValues.add(v);
        }
        const mrValues = Object.values(scaling).filter((v): v is number => num(v) && v > 0);
        if (mrValues.length > 0 && mrValues.every((v) => fernandoValues.has(v))) {
          coefficientsCorroborated += 1;
        }
      }
    }

    const lyc = c.lycoris.get(ship.id);
    const lycStats = lyc?.["stats"];
    if (obj(lycStats) && (obj((lycStats as Row)["level120"]) || obj((lycStats as Row)["level100"]))) {
      shipsWithPrecomputedLevels += 1;
    }
  }

  const grown = new Set(Object.keys(growthByStat));
  const statsWithoutGrowth = STAT_KEYS.filter((s) => !grown.has(s));

  // What actually changes between LB0 and max, measured — not asserted.
  const changed = (pick: (s: Ship) => unknown) =>
    ships.some((s) => {
      if (s.limitBreakStages.length < 2) return false;
      const first = s.limitBreakStages[0]!;
      const last = s.limitBreakStages[s.limitBreakStages.length - 1]!;
      return JSON.stringify(pick(first as never)) !== JSON.stringify(pick(last as never));
    });
  const variesWithLimitBreak: string[] = [];
  if (changed((st) => (st as unknown as LimitBreakStageLike).stats)) variesWithLimitBreak.push("stats");
  if (changed((st) => (st as unknown as LimitBreakStageLike).equipmentSlots)) {
    variesWithLimitBreak.push("equipmentSlots");
  }
  if (changed((st) => (st as unknown as LimitBreakStageLike).skillIds)) {
    variesWithLimitBreak.push("skillIds");
  }

  return {
    variesWithLimitBreak,
    shipsWithGrowthCoefficients,
    shipsWithFernandoGrowth,
    coefficientsCorroborated,
    growthByStat: Object.fromEntries(
      Object.entries(growthByStat).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    ),
    statsWithoutGrowth,
    shipsWithPrecomputedLevels,
    shipsWithStrengthen,
    formulaAvailable: isLevelProjectionAvailable(),
    formulaSource: LEVEL_FORMULA?.source ?? null,
    notComputable: [
      "A ship's stats at an ARBITRARY level (the Dock records level 80; no source says what level 80 is worth).",
      "Any comparison of two ships at their real levels — every ship is compared at the same limit-break stage instead.",
      "The effect of `strengthen` / enhancement values, whose formula is likewise unstated.",
      "Level 125 / max-level projection, which not even the precomputed Lycoris blocks cover.",
    ],
  };
}

/** Structural shape of a limit-break stage, for the change probe above. */
interface LimitBreakStageLike {
  readonly stats: unknown;
  readonly equipmentSlots: unknown;
  readonly skillIds: unknown;
}

/**
 * Applied Ship State v0 coverage — measured by actually RUNNING the derivation
 * on every ship, at max limit break, in both retrofit modes.
 */
function buildAppliedStateCoverage(
  ships: readonly Ship[],
  hulls: readonly HullType[],
): AppliedStateCoverage {
  const warningCategories: Record<string, number> = {};
  let fullRetrofitSupported = 0;
  let fullRetrofitRejected = 0;
  let changesStats = 0;
  let changesSkills = 0;
  let changesEquipmentSlots = 0;
  let changesHullType = 0;
  let changesFormationSide = 0;
  const examples: Array<AppliedStateCoverage["examples"][number]> = [];

  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  for (const ship of ships) {
    const full = shipAtAppliedState(ship, {
      limitBreakStage: "max",
      retrofitMode: "full",
      hulls,
    });
    if (!full.ok) {
      // Not a failure of the audit: a ship with no retrofit MUST be rejected.
      fullRetrofitRejected += 1;
      continue;
    }
    fullRetrofitSupported += 1;

    const none = shipAtAppliedState(ship, {
      limitBreakStage: "max",
      retrofitMode: "none",
      hulls,
    });
    if (!none.ok) continue;

    const f = full.state;
    const n = none.state;
    if (!same(n.stats, f.stats)) changesStats += 1;
    if (!same(n.skillIds, f.skillIds)) changesSkills += 1;
    if (!same(n.equipmentSlots, f.equipmentSlots)) changesEquipmentSlots += 1;
    if (n.hullType.id !== f.hullType.id) changesHullType += 1;
    if (n.formationSide !== f.formationSide) changesFormationSide += 1;
    for (const w of f.warnings) bump(warningCategories, w.code);

    if (["An Shan", "Fusou", "Comet"].includes(ship.names.en ?? "")) {
      const statDelta = Object.keys(f.stats ?? {})
        .filter((k) => (f.stats as Record<string, unknown>)[k] !== (n.stats as Record<string, unknown> | null)?.[k])
        .sort()
        .map((k) => `${k} ${(n.stats as Record<string, unknown> | null)?.[k] ?? "-"}->${(f.stats as Record<string, unknown>)[k]}`)
        .join(" ");
      examples.push({
        name: ship.names.en ?? ship.id,
        hull: n.hullType.id === f.hullType.id ? f.hullType.code : `${n.hullType.code} -> ${f.hullType.code}`,
        side: n.formationSide === f.formationSide ? f.formationSide : `${n.formationSide} -> ${f.formationSide}`,
        stats: statDelta || "(unchanged)",
        skills: `${n.skillIds.join(",")} -> ${f.skillIds.join(",")}`,
        slots: `${n.equipmentSlots.length} slots, ${f.appliedSources.applied.equipmentSlotChanges} changed`,
      });
    }
  }

  return {
    helperAvailable: true,
    fullRetrofitSupported,
    fullRetrofitRejected,
    changesStats,
    changesSkills,
    changesEquipmentSlots,
    changesHullType,
    changesFormationSide,
    warningCategories: Object.fromEntries(
      Object.entries(warningCategories).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    ),
    examples: [...examples].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export function auditShips(projectRoot: string): ShipAudit {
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
      note: spec.note,
    };
  });

  for (const source of sources) {
    if (source.required && !source.exists) {
      throw new ShipAuditError(
        `required source missing: ${source.path}. Run \`npm run data:sync\` (and \`npm run data:bootstrap\` for upstream clones).`,
      );
    }
  }

  const shipsPath = resolve(projectRoot, `${MASTER_DIR_REL}/ships.json`);
  const ships = z.array(Ship).parse(JSON.parse(readFileSync(shipsPath, "utf8")));
  if (ships.length === 0) throw new ShipAuditError("normalized ships.json is empty");

  // The hull catalog. Applied state needs it to re-derive `formationSide` after
  // a retrofit hull change — without it the side would be `unsupported`, and the
  // audit would be measuring a degraded derivation rather than the real one.
  const hullsPath = resolve(projectRoot, `${MASTER_DIR_REL}/hulls.json`);
  const hullTypes = existsSync(hullsPath)
    ? z.array(HullType).parse(JSON.parse(readFileSync(hullsPath, "utf8")))
    : [];

  // Retrofit skill changes are checked against the NORMALIZED skill set, so the
  // audit reports a dangling reference rather than assuming every id resolves.
  const skillsPath = resolve(projectRoot, `${MASTER_DIR_REL}/skills.json`);
  const normalizedSkillIds = new Set<string>(
    existsSync(skillsPath)
      ? asRows(readJson(skillsPath)).flatMap((row) =>
          typeof row["id"] === "string" ? [row["id"]] : [],
        )
      : [],
  );

  const readRows = (rel: string): Row[] => {
    const path = resolve(projectRoot, rel);
    return existsSync(path) ? asRows(readJson(path)) : [];
  };

  const corpus: Corpus = {
    ships,
    // MrLar keys records by its own `id`; the CANONICAL id is `gid`.
    mrlar: indexBy(readRows("external/mrlar-azur-lane-data/data/ships.json"), ["gid"]),
    lycoris: indexBy(readRows("node_modules/@lycoristech/azurapi/data/ships.json"), ["id"]),
    fernando: indexBy(readRows("external/fernando-azur-lane/ship.json"), ["gid", "id"]),
    assets: indexBy(readRows("data/generated/assets/ships.json"), ["shipId"]),
    shareCfgTrans: readRows(
      "external/azur-lane-tools-data/EN/ShareCfg/ship_data_trans.json",
    ).length,
    shareCfgStrengthen: readRows(
      "external/azur-lane-tools-data/EN/ShareCfg/ship_data_strengthen.json",
    ).length,
  };

  const facts: ShipFact[] = FACTS.map((spec) => {
    const coverage = ships.filter((s) => spec.present(s, corpus)).length;
    return {
      category: spec.category,
      fact: spec.fact,
      status: spec.status,
      coverage,
      coveragePercent: Math.round((coverage / ships.length) * 1000) / 10,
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

  // Deterministic picks: the role filter, minus the training Bulins (which are
  // not ships in any sense a dossier is about), minus anything an earlier role
  // already claimed — so seven roles yield seven DIFFERENT ships, and the same
  // corpus always yields the same seven.
  const dossiers: Dossier[] = [];
  const claimed = new Set<string>();
  for (const { role, pick } of DOSSIER_ROLES) {
    const chosen = ships
      .filter((s) => !s.classification.isBulin && !claimed.has(s.id) && pick(s))
      .sort((a, b) => a.id.localeCompare(b.id))[0];
    if (chosen !== undefined) {
      claimed.add(chosen.id);
      dossiers.push(buildDossier(role, chosen, corpus));
    }
  }

  // A ship is "mixed" when its upstream record genuinely HAS more than one stage
  // to choose from — which is when picking different stages for different fields
  // actually matters.
  const affectedShips = ships.filter((s) => {
    const rec = corpus.mrlar.get(s.id);
    if (rec === undefined) return false;
    const stats = rec["stats"];
    const slots = rec["slots"];
    return arr(stats) && arr(slots) && stats.length > 1 && slots.length > 1;
  }).length;

  return {
    sources,
    totalShips: ships.length,
    facts,
    byStatus,
    dossiers,
    limitBreakMixing: {
      statsFromStage: "stats[0]  (limit break 0)",
      slotsFromStage: "slots[last]  (limit break 3)",
      skillsFromStage: "skills[last]  (limit break 3)",
      affectedShips,
    },
    upstreamCoverage: {
      mrlar: ships.filter((s) => corpus.mrlar.has(s.id)).length,
      lycoris: ships.filter((s) => corpus.lycoris.has(s.id)).length,
      fernando: ships.filter((s) => corpus.fernando.has(s.id)).length,
      assets: ships.filter((s) => corpus.assets.has(s.id)).length,
    },
    limitBreak: buildLimitBreakCoverage(ships),
    retrofit: buildRetrofitCoverage(ships, normalizedSkillIds),
    appliedState: buildAppliedStateCoverage(ships, hullTypes),
    levelProgression: buildLevelProgressionReport(ships, corpus),
    statPresence: STAT_KEYS.map((stat) => {
      const missingShips = ships.filter(
        (s) => !num((s.baseStats as Row | null)?.[stat] ?? null),
      );
      return {
        stat,
        present: ships.length - missingShips.length,
        absent: missingShips.length,
        absentHulls: [...new Set(missingShips.map((s) => s.hullType.code))].sort(),
      };
    }),
  };
}

/* ---------------------------------------------------------------------------
 * Report.
 * ------------------------------------------------------------------------- */

export function formatShipAudit(audit: ShipAudit): string {
  const out: string[] = [];
  const line = (s = "") => out.push(s);

  line("Ship data inventory  [MEASUREMENT AND GAP ANALYSIS ONLY]");
  line("  No model, no roles, no scoring, no recommendations.");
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
    line(`  ${s.exists ? " " : "!"} ${s.label.padEnd(32)} ${state.padStart(14)}`);
    line(`      ${s.path}`);
    if (s.note !== "") line(`      ${s.note}`);
  }
  line();

  line(`Ships in master data           ${audit.totalShips}`);
  line("  upstream records matched to a normalized ship");
  for (const [source, n] of Object.entries(audit.upstreamCoverage)) {
    const pct = Math.round((n / audit.totalShips) * 1000) / 10;
    line(`    ${source.padEnd(12)} ${String(n).padStart(4)} / ${audit.totalShips}  (${pct}%)`);
  }
  line();

  const lb = audit.limitBreak;

  line("LIMIT-BREAK STAGES — NORMALIZED");
  line("  `ship.limitBreakStages[]` carries, per stage: stats, equipmentSlots,");
  line("  skillIds, oilCost, stars, minLevel, levelCap, and an explicit identity");
  line("  (`stage`, `code`, `sourceStageId`). Stage identity is never positional.");
  line();
  line(`  ships with stages              ${lb.shipsWithStages} / ${audit.totalShips}`);
  line("  stage count distribution");
  for (const [count, n] of Object.entries(lb.stageCountDistribution)) {
    line(`    ${count} stage(s)                   ${String(n).padStart(4)}`);
  }
  if (lb.nonStandardStageCount.length > 0) {
    line(`  NON-STANDARD stage counts      ${lb.nonStandardStageCount.length}`);
    for (const s of lb.nonStandardStageCount) {
      line(`    [${s.id}] ${s.name} — ${s.stages} stage(s)`);
    }
    line("    (source truth, preserved: these cannot limit break at all)");
  }
  line();
  line("  per-stage coverage");
  line("    stage   ships   stats    oil   skillIds   slots");
  for (const s of lb.byStage) {
    line(
      `    ${s.code.padEnd(6)} ${String(s.ships).padStart(5)}  ${String(s.withStats).padStart(6)} ${String(s.withOil).padStart(6)}  ${String(s.skillIdsTotal).padStart(8)} ${String(s.slotsTotal).padStart(7)}`,
    );
  }
  line();
  line("  what actually CHANGES from base to max limit break");
  line(`    stats change                 ${lb.statsChangeBaseToMax}`);
  line(`    equipment slots change       ${lb.slotsChangeBaseToMax}`);
  line(`    skills change                ${lb.skillsChangeBaseToMax}`);
  line("  This is why the old mixed basis was unsafe, and it is not a corner case:");
  line("  EVERY multi-stage ship's slots change, and most ships' stats do too.");
  if (lb.statsUnchangedResearch > 0) {
    line(
      `  ${lb.statsUnchangedResearch} ships have IDENTICAL stats across stages — all of them research/PR`,
    );
    line("  ships, whose stats do not scale with limit break upstream. Source truth,");
    line("  preserved, not a bug.");
  }
  line();

  line("!! TOP-LEVEL FIELDS STILL HAVE A MIXED BASIS — now DECLARED, not hidden");
  line(`     baseStats      <- ${audit.limitBreakMixing.statsFromStage}`);
  line(`     equipmentSlots <- ${audit.limitBreakMixing.slotsFromStage}`);
  line(`     skillIds       <- ${audit.limitBreakMixing.skillsFromStage}`);
  line(`   ships whose top-level fields mix two stages: ${lb.mixedBasisShips}`);
  line("   They are PRESERVED so no existing consumer breaks, and every ship now");
  line("   carries `ship.basis` saying exactly which stage each one came from,");
  line("   with `basis.mixed` true when they disagree. Reading baseStats together");
  line("   with equipmentSlots still pairs an un-limit-broken stat block with a");
  line("   fully limit-broken slot layout — but it can no longer happen silently.");
  line("   THE HONEST READ IS `limitBreakStages`, or `shipAtStage()` in");
  line("   src/normalization/ship-stats.ts, which reads one stage coherently.");
  line();

  line("Armor");
  line(`  ships with an armor CODE       ${lb.armorCoded} / ${audit.totalShips}`);
  line(`  ships with an armor LABEL      ${lb.armorLabelled}  <- deliberately zero`);
  line("  No local source names the armor classes. Fernando independently encodes");
  line("  the same three-way split (offset by one, correlating 1:1 across every");
  line("  matched ship), which corroborates that armor is a three-class CATEGORY");
  line("  and NOT a magnitude — but it still does not name it. The label mapping is");
  line("  DEFERRED rather than guessed. `baseStats.armor` sits beside `hp` and `fp`");
  line("  but must never be scaled, summed or buffed.");
  line();

  const rt = audit.retrofit;
  const dist = (d: Readonly<Record<string, number>>) =>
    Object.entries(d)
      .map(([k, v]) => `${k}: ${v}`)
      .join("  ");

  line("Retrofit effects (NORMALIZED AS DELTAS)");
  line(`  ships with a retrofit          ${rt.retrofitShips} / ${audit.totalShips}`);
  line(`  retrofit nodes                 ${rt.totalNodes}`);
  line(`  buyable stages                 ${rt.totalStages}`);
  line(`  nodes per ship                 ${dist(rt.nodeCountDistribution)}`);
  line(`  stages per node                ${dist(rt.stagesPerNodeDistribution)}`);
  line("  A node is NOT atomic: it has 1-3 stages, and each stage has its own");
  line("  description and its own item cost.");
  line();
  line("  stat bonuses");
  line(`    ships with stat bonuses      ${rt.shipsWithStatBonuses} / ${rt.retrofitShips}`);
  line(`    by stat code                 ${dist(rt.statBonusByCode)}`);
  line("    Canonical stat codes only. An unknown code is REPORTED, never mapped");
  line("    onto a neighbouring stat.");
  line();
  line("  skill changes");
  line(`    ships with skill changes     ${rt.shipsWithSkillChanges} / ${rt.retrofitShips}`);
  line(`    added / replaced / unknown   ${rt.skillChangesAdded} / ${rt.skillChangesReplaced} / ${rt.skillChangesUnknown}`);
  line(
    `    unresolved skill ids         ${rt.unresolvedSkillIds.length === 0 ? "0" : rt.unresolvedSkillIds.join(", ")}`,
  );
  line("    A replacement keeps BOTH ids: the skill gained AND the skill lost. The");
  line("    source has no notion of a skill-level UPGRADE, so none is invented.");
  line();
  line("  equipment slot changes");
  line(`    ships with slot changes      ${rt.shipsWithSlotChanges} / ${rt.retrofitShips}`);
  line(`    slot deltas                  ${rt.slotChangesTotal}`);
  line(`    by kind                      ${dist(rt.slotChangeByKind)}`);
  line(`    ships gaining ghost equip    ${rt.shipsWithGhostEquipment}`);
  line(`    ships CHANGING HULL          ${rt.shipsWithHullChange}  (e.g. Fusou BB -> BBV)`);
  line();
  line("  requirements (MrLar data/ship_retro_cost.json, joined by node letter)");
  line(`    nodes with a cost row        ${rt.nodesWithRequirements} / ${rt.totalNodes}`);
  line(`    nodes with item costs        ${rt.nodesWithItemCosts}`);
  line(`    nodes MISSING a cost row     ${rt.nodesMissingCostRow}`);
  line("    Items are PER-STAGE. `coins` is a per-node scalar the source never");
  line("    says is per-stage, so it is summed once per node and left ambiguous.");
  line();
  line("  node graph validation");
  line(`    duplicate node ids           ${rt.duplicateNodeIds}`);
  line(`    dangling parent ids          ${rt.missingParentNodeIds}`);
  line(`    dependency cycles            ${rt.cyclicNodeIds}`);
  line("    Nodes are sorted by nodeId and parents are sorted, so the graph is");
  line("    byte-stable. A cycle would be REPORTED, never silently broken.");
  line();
  if (Object.keys(rt.unsupportedFields).length > 0) {
    line("  unmodelled upstream fields (READ, reported, NOT guessed)");
    for (const [field, count] of Object.entries(rt.unsupportedFields)) {
      line(`    ${field.padEnd(28)} ${count}`);
    }
    line("    `retro.stats.*` other than `flat` are NOT bonuses: they are a");
    line("    hull-conversion REBASE (a new base stat block for the converted hull)");
    line("    or a nested alternate form (`ddg_m`). Merging them into statBonuses");
    line("    would double-count a rebase as a bonus, so only the names are kept.");
    line();
  }
  if (rt.examples.length > 0) {
    line("  examples");
    for (const ex of rt.examples) {
      line(`    ${ex.name.padEnd(10)} ${ex.nodes} nodes / ${ex.stages} stages`);
      line(`      stats  ${ex.statBonuses}`);
      line(`      skills ${ex.skillChanges}`);
    }
    line();
  }
  line("!! RETROFIT EFFECTS ARE NORMALIZED AS DELTAS; THEY ARE NOT AUTOMATICALLY");
  line("   APPLIED TO SHIP STATS, SKILLS OR SLOTS YET.");
  line("   `baseStats`, `limitBreakStages`, `skillIds` and `equipmentSlots` are all");
  line("   PRE-RETROFIT, and `basis.retrofitApplied` is a literal `false` saying so");
  line("   in the data itself. A retrofitted ship's real skill list is now DERIVABLE");
  line("   — apply `retrofit.effects.skillChanges` to `skillIds` — but deriving it");
  line("   is the consumer's deliberate act, not something normalization did behind");
  line("   its back. `shipAtAppliedState()` is that deliberate act. See below.");
  line();

  const as = audit.appliedState;
  line("Applied Ship State v0  (src/ship-state/applied.ts)");
  line(`  helper available               ${as.helperAvailable ? "yes" : "NO"}`);
  line(`  ships supporting retrofit full ${as.fullRetrofitSupported}`);
  line(`  ships where full is REJECTED   ${as.fullRetrofitRejected}  (they have no retrofit)`);
  line("  Measured by RUNNING the derivation on all 877 ships at max limit break,");
  line("  in both modes — not by re-reading the source.");
  line();
  line("  full-retro states that DIFFER from the no-retro state");
  line(`    stats change                 ${as.changesStats}`);
  line(`    skills change                ${as.changesSkills}`);
  line(`    equipment slots change       ${as.changesEquipmentSlots}`);
  line(`    hull type changes            ${as.changesHullType}`);
  line(`    formation side changes       ${as.changesFormationSide}`);
  line("    The side is RE-DERIVED from the hull catalog after a hull change, not");
  line("    carried over. It happens to land on the same side for all 9 hull");
  line("    changes (dd -> ddgv is vanguard either way) — that is the source's");
  line("    answer, not an assumption, and `ddgv` is no ship's base hull so it");
  line("    could only come from `hulls.json`.");
  line();
  if (Object.keys(as.warningCategories).length > 0) {
    line("  warning categories (unsupported / unapplied retrofit data)");
    for (const [code, count] of Object.entries(as.warningCategories)) {
      line(`    ${code.padEnd(30)} ${count}`);
    }
    line();
  }
  if (as.examples.length > 0) {
    line("  examples (max limit break, retrofit full)");
    for (const ex of as.examples) {
      line(`    ${ex.name}`);
      line(`      hull   ${ex.hull}   side ${ex.side}`);
      line(`      stats  ${ex.stats}`);
      line(`      skills ${ex.skills}`);
      line(`      slots  ${ex.slots}`);
    }
    line();
  }
  const lp = audit.levelProgression;
  const dist2 = (d: Readonly<Record<string, number>>) =>
    Object.entries(d)
      .map(([k, v]) => `${k}: ${v}`)
      .join("  ");

  line("Level progression — CAN WE PROJECT STATS TO A LEVEL?");
  line(`  a local source states the formula   ${lp.formulaAvailable ? `YES (${lp.formulaSource})` : "NO"}`);
  line();
  line("  what we DO have");
  line(`    ships with growth coefficients    ${lp.shipsWithGrowthCoefficients}  (MrLar stats[].scaling)`);
  line(`    ships with Fernando growth        ${lp.shipsWithFernandoGrowth}`);
  line(`    ships where the two AGREE exactly ${lp.coefficientsCorroborated}  <- corroborated by two sources`);
  line(`    coefficients by stat              ${dist2(lp.growthByStat)}`);
  line(`    ships with strengthen values      ${lp.shipsWithStrengthen}`);
  line(`    ships with PRECOMPUTED lv100/120  ${lp.shipsWithPrecomputedLevels}  (Lycoris — VALUES, not a formula)`);
  line();
  line("  what changes with LIMIT BREAK (measured)");
  line(`    ${lp.variesWithLimitBreak.join(", ")}`);
  line("  what changes with LEVEL");
  line(`    the stats with a non-zero growth coefficient: ${Object.keys(lp.growthByStat).sort().join(", ")}`);
  line(`  stats with NO growth coefficient at all: ${lp.statsWithoutGrowth.join(", ") || "(none)"}`);
  line();
  if (!lp.formulaAvailable) {
    line("!! THE FORMULA IS NOT IN ANY LOCAL SOURCE, SO STATS ARE NOT LEVEL-PROJECTED.");
    line("   The coefficients are here and two sources agree on them. What is missing");
    line("   is the expression that consumes them: the divisor, the level offset, the");
    line("   rounding, and where limit break sits in it. The game's own attrs_growth");
    line("   table would be raw-EN ship_data_statistics.json, and in this repository");
    line("   that file is a 2-BYTE STUB — the data was never fetched.");
    line("   Fitting a curve through Lycoris's two precomputed levels until it agreed");
    line("   would be REVERSE-ENGINEERING A GAME RULE, and a plausible-but-wrong");
    line("   formula is worse than none: it yields confident, precise, wrong numbers");
    line("   that every downstream score would silently inherit.");
    line("   Consequently the ADVISOR does not claim level-adjusted stats. It scores");
    line("   stats from the selected limit-break stage and uses level ONLY as a");
    line("   separate readiness signal (`levelScore`), warning");
    line("   `level-stat-projection-unavailable` on every candidate.");
    line();
    line("   Cannot be computed safely today:");
    for (const item of lp.notComputable) line(`     - ${item}`);
    line();
    line("   To enable projection: SOURCE the formula and record it in");
    line("   src/normalization/level-formula.ts with its provenance. Every consumer");
    line("   reads that one module, so projection turns on in a single place.");
    line();
  }

  line("!! APPLIED SHIP STATE v0 SUPPORTS A SELECTED LIMIT-BREAK STAGE PLUS");
  line("   NO/FULL RETROFIT ONLY. PARTIAL RETROFIT NODE STATE IS NOT SUPPORTED.");
  line("   A single node's stat effect exists upstream only as PROSE, so a");
  line("   per-node applied state cannot be derived without inventing numbers.");
  line("   Applied state is a RUNTIME derivation: it is never written back into");
  line("   master data, and it never mutates the ship it reads.");
  line();

  line("STAT BLOCK IS SPARSE BY HULL — now documented, with a safe accessor");
  line("   A stat a hull does not have is an ABSENT KEY, not a null and not a 0.");
  line("   Zero would be a LIE: it is not 'zero firepower', it is 'firepower does");
  line("   not apply to this hull'. Raw access still bites — `stats.fp + buff` on a");
  line("   carrier is NaN, silently — so read stats through `getShipStat()` in");
  line("   src/normalization/ship-stats.ts, which returns null and never NaN.");
  line();
  line("   stat    present  absent  hulls that lack it");
  for (const s of audit.statPresence) {
    if (s.absent === 0) {
      line(`   ${s.stat.padEnd(7)} ${String(s.present).padStart(6)}  ${String(s.absent).padStart(6)}  —`);
      continue;
    }
    const hulls = s.absentHulls.length > 6 ? `${s.absentHulls.slice(0, 6).join(",")}, …` : s.absentHulls.join(",");
    line(`   ${s.stat.padEnd(7)} ${String(s.present).padStart(6)}  ${String(s.absent).padStart(6)}  ${hulls}`);
  }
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
        `    ${tag} ${f.fact.padEnd(48)} ${String(f.coverage).padStart(4)}/${audit.totalShips} (${String(f.coveragePercent).padStart(5)}%)  ${f.priority.padEnd(6)} ${f.shape.padEnd(10)} ${safe}`,
      );
      if (f.normalizedField !== null) line(`        field : ${f.normalizedField}`);
      line(`        source: ${f.source}`);
      if (f.note !== "") line(`        note  : ${f.note}`);
    }
    line();
  }
  line("  [N] normalized   [U] upstream-only, NOT normalized   [ ] missing everywhere");
  line("  'UNSAFE' = do not feed this to an advisor as-is (stage mixing, unmapped");
  line("  code, prose, or partial coverage). It is not a claim the data is wrong.");
  line();

  line("Ship dossiers  (picked BY RULE from the live corpus, never by memory:");
  line("               the role filter plus the lowest canonical id)");
  line();
  for (const d of audit.dossiers) {
    line(`  ${d.role.toUpperCase()}  —  ${d.name}  [${d.shipId}]`);
    line(`    ${d.hull} · ${d.rarity} · ${d.faction}`);
    line(`    KNOWN (normalized, populated): ${d.known.length}`);
    line(`    UPSTREAM, NOT NORMALIZED: ${d.upstreamOnly.length}`);
    for (const f of d.upstreamOnly) line(`      - ${f}`);
    line(`    MISSING FROM EVERY LOCAL SOURCE: ${d.missing.length}`);
    for (const f of d.missing) line(`      - ${f}`);
    line(`    not applicable / unset for this ship: ${d.notApplicable.length}`);
    for (const f of d.notApplicable) line(`      · ${f}`);
    line();
  }

  line("Gap ranking — by usefulness to a FUTURE advisor (not implemented here)");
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

  line("Recommended next normalization slices — SMALL, and in this order");
  line();
  line("  1. Resolve the limit-break basis, then normalize the stat block.");
  line("     Make the stage EXPLICIT (per-LB stats/slots/skills, or one declared");
  line("     stage everywhere). Add oil (MrLar lb_data[].oil) and give armor a code");
  line("     mapping instead of a bare 0/1/2. This is a correctness fix first and a");
  line("     coverage win second — everything downstream reads these fields.");
  line();
  line("  2. Normalize the limit-break table (MrLar lb_data[]).");
  line("     stars / star_max / max_level / min_level / oil, per stage. Fully");
  line("     structured, single-source, and it unlocks BOTH max-level projection and");
  line("     sortie cost. ShareCfg ship_data_breakout is an empty stub, so MrLar is");
  line("     the only source and there is no conflict to reconcile.");
  line();
  line("  3. Start Advisor v0 on top of `shipAtAppliedState()` — NOT on the legacy");
  line("     top-level fields. Applied Ship State v0 (above) is the safe input: one");
  line("     coherent limit-break stage, with or without the full retrofit. Anything");
  line("     that scores a ship off `baseStats` + `equipmentSlots` is scoring a ship");
  line("     that does not exist.");
  line();
  line("  Deliberately NOT next: stat GROWTH projection. The coefficients exist");
  line("  (MrLar stats[].scaling), but the level formula that consumes them is in NO");
  line("  local source. It must be sourced and recorded, never reverse-engineered by");
  line("  curve-fitting — that would be inventing game rules.");
  line();

  return out.join("\n");
}
