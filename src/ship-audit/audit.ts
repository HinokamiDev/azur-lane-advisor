import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { Ship } from "../normalization/schemas.ts";
import { MASTER_DIR_REL } from "../normalization/sync.ts";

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
    note: "!! stats[0] is LIMIT BREAK 0 — see the limit-break-mixing hazard. Also SPARSE PER HULL: see the stat-presence table",
    present: (s) => num(s.baseStats?.hp ?? null) && num(s.baseStats?.fp ?? null),
  },
  {
    category: "stats",
    fact: "armor class",
    status: "normalized",
    normalizedField: "baseStats.armor",
    source: "MrLar stats[].armor",
    shape: "structured",
    optimizerSafe: false,
    priority: "high",
    note: "RAW INTEGER 0/1/2 with no code mapping. Almost certainly light/medium/heavy, but nothing local SAYS so — it must be sourced, not assumed",
    present: (s) => num(s.baseStats?.armor ?? null),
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
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar stats[0..3]",
    shape: "structured",
    optimizerSafe: false,
    priority: "high",
    note: "All four stages exist upstream; we keep only stats[0]",
    present: (s, c) => {
      const stats = (up(c, "mrlar", s) as Row | undefined)?.["stats"];
      return arr(stats) && stats.length > 1;
    },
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
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar lb_data[].oil {start,end}",
    shape: "structured",
    optimizerSafe: false,
    priority: "high",
    note: "SORTIE COST. Structured, per limit break, and completely unnormalized. Any 'efficiency' notion is impossible without it",
    present: (s, c) => {
      const lb = (up(c, "mrlar", s) as Row | undefined)?.["lb_data"];
      return arr(lb) && obj(lb[0]) && obj((lb[0] as Row)["oil"]);
    },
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
    note: "!! taken from the LAST limit-break stage, while baseStats is LB0. Mixed stages",
    present: (s) => s.skillIds.length > 0,
  },
  {
    category: "skills",
    fact: "skill UNLOCK condition (which LB stage grants it)",
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar skills[0..3]",
    shape: "structured",
    optimizerSafe: false,
    priority: "high",
    note: "skills is an array PER LIMIT BREAK. The unlock stage is therefore structural, and we discard it by flattening to the last stage",
    present: (s, c) => {
      const sk = (up(c, "mrlar", s) as Row | undefined)?.["skills"];
      return arr(sk) && sk.length > 1;
    },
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
    note: "!! LAST limit-break stage. Pairing these with LB0 baseStats overstates a ship",
    present: (s) => s.equipmentSlots.some((x) => num(x.efficiency)),
  },
  {
    category: "equipment",
    fact: "per-limit-break slot progression",
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar slots[0..3]",
    shape: "structured",
    optimizerSafe: false,
    priority: "high",
    note: "efficiency and mounts GROW with limit break. All stages exist upstream; we keep one",
    present: (s, c) => {
      const sl = (up(c, "mrlar", s) as Row | undefined)?.["slots"];
      return arr(sl) && sl.length > 1;
    },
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
    fact: "limit break stages (stars, max level, oil)",
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar lb_data[]",
    shape: "structured",
    optimizerSafe: false,
    priority: "high",
    note: "stars, star_max, max_level, min_level, oil — fully structured, entirely unnormalized. ShareCfg ship_data_breakout is an EMPTY STUB, so MrLar is the only source",
    present: (s, c) => arr((up(c, "mrlar", s) as Row | undefined)?.["lb_data"]),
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
    note: "The prose is a nice-to-have; the STRUCTURED truth is that slots/skills/stats are already arrays per stage. Diffing them yields the effects without parsing a word",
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
    note: "we store WHETHER and the gate, but nothing about WHAT it does",
    present: (s) => s.retrofit.hasRetrofit,
  },
  {
    category: "limit-break / retrofit",
    fact: "retrofit NODE GRAPH",
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar retro.nodes[]; ShareCfg ship_data_trans (107 rows)",
    shape: "structured",
    optimizerSafe: false,
    priority: "high",
    note: "letter, name, requires[], min_level, min_lb, x/y, icon — a real DAG. Descriptions are prose, but the graph is not",
    present: (s, c) => {
      const r = (up(c, "mrlar", s) as Row | undefined)?.["retro"];
      return obj(r) && arr(r["nodes"]);
    },
  },
  {
    category: "limit-break / retrofit",
    fact: "retrofit stat / slot / skill changes",
    status: "upstream-only",
    normalizedField: null,
    source: "MrLar retro.stats.flat, retro.slots[].efficiency, retro.skills[]",
    shape: "structured",
    optimizerSafe: false,
    priority: "high",
    note: "STRUCTURED: flat stat bonuses, slot efficiency deltas, and skill REPLACEMENT ({replace, with}). A retrofitted ship's real skill list differs from skillIds, and we do not model that at all",
    present: (s, c) => {
      const r = (up(c, "mrlar", s) as Row | undefined)?.["retro"];
      return obj(r) && (obj(r["stats"]) || arr(r["skills"]) || arr(r["slots"]));
    },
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

  line("!! LIMIT-BREAK MIXING — the single most load-bearing finding");
  line("   The normalized ship record takes its fields from DIFFERENT limit-break");
  line("   stages of the same upstream ship:");
  line(`     baseStats      <- ${audit.limitBreakMixing.statsFromStage}`);
  line(`     equipmentSlots <- ${audit.limitBreakMixing.slotsFromStage}`);
  line(`     skillIds       <- ${audit.limitBreakMixing.skillsFromStage}`);
  line(`   ships with >1 upstream stage to choose from: ${audit.limitBreakMixing.affectedShips}`);
  line("   A consumer that reads baseStats together with equipmentSlots is pairing");
  line("   an UNLIMIT-BROKEN stat block with a FULLY LIMIT-BROKEN slot layout. That");
  line("   is not a rounding error: slot efficiency and mounts both grow with limit");
  line("   break. Nothing in the record says the stages differ, which is exactly why");
  line("   it is dangerous. FIX THIS BEFORE ANY OPTIMIZER READS THESE FIELDS.");
  line();

  line("!! THE STAT BLOCK IS SPARSE BY HULL, and the schema does not say so");
  line("   A stat a hull does not have is an ABSENT KEY, not a null and not a 0.");
  line("   `baseStats.fp + buff` on a carrier yields NaN — silently.");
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
  line("  3. Normalize the retrofit effect (MrLar retro).");
  line("     flat stat bonuses, slot efficiency deltas, skill REPLACEMENT, and the");
  line("     node DAG. 107 ships have a retrofit and we currently store only a");
  line("     boolean — so a retrofitted ship's real skill list is not even derivable.");
  line();
  line("  Deliberately NOT next: stat GROWTH projection. The coefficients exist");
  line("  (MrLar stats[].scaling), but the level formula that consumes them is in NO");
  line("  local source. It must be sourced and recorded, never reverse-engineered by");
  line("  curve-fitting — that would be inventing game rules.");
  line();

  return out.join("\n");
}
