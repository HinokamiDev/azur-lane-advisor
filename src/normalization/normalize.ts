import {
  AUGMENT_TYPES,
  COLLAB_NATION_IDS,
  EQUIPMENT_TYPES,
  HULL_TYPES,
  NATIONS,
  RARITIES,
  SHIP_FLAG_BULIN,
  SHIP_FLAG_FATE,
  SHIP_FLAG_META,
  SHIP_FLAG_RESEARCH,
  SHIP_FLAG_RETRO,
  SKILL_TYPES,
  resolveCatalog,
} from "./catalogs.ts";
import type { LoadedSources, MrLarShip, RawEnShipDataByType } from "./loaders.ts";
import { buildSkillParameters } from "./skill-parameters.ts";
import { extractStatBuffs } from "./skill-effects.ts";
import { buildWeaponPerformance } from "./equipment-weapon.ts";
import { buildAircraftPerformance } from "./equipment-aircraft.ts";
import type {
  Augment,
  Equipment,
  FieldProvenance,
  HullType,
  ProvenanceMap,
  RetrofitItemCost,
  RetrofitNode,
  RetrofitNodeStage,
  RetrofitSkillChange,
  RetrofitSlotChange,
  RetrofitStatBonus,
  Ship,
  Skill,
  SourceIdentifiers,
} from "./schemas.ts";
import type { z } from "zod";
import {
  ConflictRecord as ConflictRecordSchema,
  FormationSide,
  InvalidReference as InvalidReferenceSchema,
  StatCode,
  UnmatchedRecord as UnmatchedRecordSchema,
} from "./schemas.ts";

type ConflictRecord = z.infer<typeof ConflictRecordSchema>;
type UnmatchedRecord = z.infer<typeof UnmatchedRecordSchema>;
type InvalidReference = z.infer<typeof InvalidReferenceSchema>;

// ---------- helpers ----------

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function asStringArray(x: unknown): string[] {
  if (!Array.isArray(x)) return [];
  return x.filter((v): v is string => typeof v === "string");
}

function flattenLabels(labels: unknown): string[] {
  if (!Array.isArray(labels)) return [];
  const out: string[] = [];
  for (const item of labels) {
    if (typeof item === "string") out.push(item);
    else if (Array.isArray(item)) {
      for (const inner of item) if (typeof inner === "string") out.push(inner);
    }
  }
  return out;
}

function shipClassification(ship: MrLarShip): Ship["classification"] {
  const flags = ship.flags;
  const tags = asStringArray(ship.tags);
  const hasRetrofit = (flags & SHIP_FLAG_RETRO) !== 0 || isRecord(ship.retro);
  const isBulin = (flags & SHIP_FLAG_BULIN) !== 0;
  const isResearch = (flags & SHIP_FLAG_RESEARCH) !== 0;
  const isFate = (flags & SHIP_FLAG_FATE) !== 0;
  const isMeta = (flags & SHIP_FLAG_META) !== 0;
  const isCollab = COLLAB_NATION_IDS.includes(ship.nation);
  const isMuSeries = tags.includes("μ");
  // Structural little-form indicators: MrLar tags for the "little-series"
  // dorm-only child forms. Do not infer from name.
  const littleTags = ["little-series", "little-beavers", "little-musashi"];
  const isLittleForm = tags.some((t) => littleTags.includes(t));
  const isBase =
    !isBulin && !isResearch && !isFate && !isMeta && !isCollab && !isMuSeries && !isLittleForm;
  return {
    isBase,
    hasRetrofit,
    isBulin,
    isResearch,
    isFate,
    isMeta,
    isCollab,
    isMuSeries,
    isLittleForm,
  };
}


/**
 * The fleet side a hull deploys on, from the game's OWN `team_type`.
 *
 * `EN/ShareCfg/ship_data_by_type.json` is keyed by hull-type id and states the
 * side directly, so nothing here is inferred from the hull code or from game
 * knowledge. It resolves every special hull on its own: `ar` (Repair) and `bm`
 * (Monitor) are `main`; `cb` (Large Cruiser) and `ae` (Munition Ship) are
 * `vanguard`; `ssv` (Aviation Submarine) is `submarine`; and the two DDG hulls
 * split by their own entries — `ddgv` is vanguard while `ddgm` is main.
 *
 * A hull with no entry, or with a `team_type` the game does not use for
 * deployment, resolves to `unsupported`. That is deliberate: an unclassifiable
 * hull must never silently default into a real fleet side.
 */
function formationSideFor(
  hullId: number,
  byType: Record<string, RawEnShipDataByType>,
): Ship["formationSide"] {
  const entry = byType[String(hullId)];
  const raw = entry?.team_type;
  if (typeof raw !== "string") return "unsupported";
  const parsed = FormationSide.safeParse(raw);
  // `unsupported` is not a real `team_type`, so a literal match on it is a
  // source value we do not understand — treat it as unsupported anyway.
  return parsed.success && parsed.data !== "unsupported" ? parsed.data : "unsupported";
}

/**
 * The hull catalog: every hull the game defines, with its fleet side.
 *
 * Emitted as master data so that RUNTIME code (applied ship state) can re-derive
 * `formationSide` after a retrofit hull change without inferring it from the hull
 * code. It reuses `formationSideFor` — the same resolver, the same source — so
 * there is exactly one place that decides what side a hull deploys on.
 *
 * The union of the local hull catalog and the source's own keys, so a hull the
 * game knows but we have no code for is still listed (as `unsupported`) rather
 * than silently missing.
 */
export function normalizeHullTypes(sources: LoadedSources): HullType[] {
  const { rawEn } = sources;
  const ids = new Set<number>(Object.keys(HULL_TYPES).map(Number));
  for (const key of Object.keys(rawEn.shipDataByType)) {
    const id = Number(key);
    if (Number.isInteger(id)) ids.add(id);
  }

  return [...ids]
    .sort((a, b) => a - b)
    .map((id) => {
      const entry = rawEn.shipDataByType[String(id)];
      const typeName = entry?.type_name;
      return {
        ...resolveCatalog(HULL_TYPES, id),
        typeName: typeof typeName === "string" && typeName !== "" ? typeName : null,
        formationSide: formationSideFor(id, rawEn.shipDataByType),
        provenance: [
          {
            ...prov("azur-lane-tools-data", RAWEN_SHIP_BY_TYPE_PATH, String(id), rawEn.commit),
            transformation: "team_type / type_name of the hull type",
          },
        ],
      };
    });
}

/** Turn one MrLar stat record into a normalized, SPARSE stat block. */
function statBlockOf(raw: unknown): Ship["baseStats"] {
  if (!isRecord(raw)) return null;
  const out: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(raw)) {
    // `scaling` and `strengthen` are nested objects, not stats. They are a
    // separate (still unnormalized) fact and must not leak into a stat block.
    if (typeof v === "number") out[k] = v;
    else if (v === null) out[k] = null;
  }
  return out;
}

/** Turn ONE stage's slot array into normalized slots. */
function parseSlotArray(raw: unknown): Ship["equipmentSlots"] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry, i) => {
      if (!isRecord(entry)) return null;
      const s = entry as Record<string, unknown>;
      const types = Array.isArray(s["types"])
        ? (s["types"].filter((n) => typeof n === "number") as number[])
        : [];
      const rec: Ship["equipmentSlots"][number] = {
        slotIndex: i + 1,
        equipmentTypes: types,
        parallel: typeof s["parallel"] === "number" ? s["parallel"] : 0,
        efficiency: typeof s["efficiency"] === "number" ? s["efficiency"] : 0,
        base: typeof s["base"] === "number" ? s["base"] : 0,
        preload: typeof s["preload"] === "number" ? s["preload"] : 0,
        defaultEquipmentId:
          typeof s["default_id"] === "number" ? s["default_id"] : null,
      };
      if (typeof s["capacity"] === "number") {
        return { ...rec, capacity: s["capacity"] };
      }
      return rec;
    })
    .filter((s): s is Ship["equipmentSlots"][number] => s !== null);
}

/** Turn ONE stage's skill array into skill ids. */
function parseSkillArray(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((n): n is number => typeof n === "number");
}

const STAGE_CODES = ["lb0", "lb1", "lb2", "lb3"] as const;

/**
 * Build the explicit limit-break stages.
 *
 * MrLar states four parallel arrays — `lb_data`, `stats`, `slots`, `skills` —
 * and they are index-aligned for every one of the 877 ships (874 with four
 * stages, and the three training Bulins with one, which cannot limit break).
 * That alignment is ASSERTED here rather than assumed: a ship whose arrays
 * disagree produces a warning and the stages we can actually vouch for, instead
 * of a stage silently stitched together from mismatched sources.
 */
function parseLimitBreakStages(
  ship: MrLarShip,
  warn: (message: string) => void,
): Ship["limitBreakStages"] {
  const lbData = Array.isArray(ship.lb_data) ? ship.lb_data : [];
  const stats = Array.isArray(ship.stats) ? ship.stats : [];
  const slots = Array.isArray(ship.slots) ? ship.slots : [];
  const skills = Array.isArray(ship.skills) ? ship.skills : [];

  if (lbData.length === 0) {
    warn("limit-break: source carries no lb_data; no stages normalized");
    return [];
  }

  const lengths = [lbData.length, stats.length, slots.length, skills.length];
  if (new Set(lengths).size !== 1) {
    warn(
      `limit-break: source stage arrays disagree (lb_data=${lbData.length} stats=${stats.length} slots=${slots.length} skills=${skills.length}); stages built only for the shared prefix`,
    );
  }
  const count = Math.min(...lengths);

  const out: Ship["limitBreakStages"] = [];
  for (let i = 0; i < count; i += 1) {
    const lb = lbData[i];
    if (!isRecord(lb)) continue;
    const id = typeof lb["id"] === "number" ? lb["id"] : null;
    if (id === null) {
      warn(`limit-break: stage ${i} has no source id; skipped`);
      continue;
    }

    const oilRaw = lb["oil"];
    const oilCost =
      isRecord(oilRaw) &&
      typeof oilRaw["start"] === "number" &&
      typeof oilRaw["end"] === "number"
        ? { start: oilRaw["start"], end: oilRaw["end"] }
        : null;

    // The source writes a literal 0 for "no further cap" on the final stage. A
    // ship capped at level zero is not a thing; storing the raw 0 would read as
    // "cannot be levelled". Translate the sentinel once, here.
    const rawCap = typeof lb["max_level"] === "number" ? lb["max_level"] : 0;
    const levelCap = rawCap > 0 ? rawCap : null;

    out.push({
      stage: i,
      code: STAGE_CODES[i] ?? `lb${i}`,
      sourceStageId: id,
      isBase: i === 0,
      isMax: i === count - 1,
      stars: typeof lb["stars"] === "number" ? lb["stars"] : 0,
      starMax: typeof lb["star_max"] === "number" ? lb["star_max"] : 0,
      minLevel: typeof lb["min_level"] === "number" ? lb["min_level"] : 0,
      levelCap,
      oilCost,
      stats: statBlockOf(stats[i]),
      skillIds: parseSkillArray(skills[i]),
      equipmentSlots: parseSlotArray(slots[i]),
    });
  }
  return out;
}

/**
 * Armor: the code, preserved. The LABEL is deliberately null.
 *
 * No local source names the classes. Fernando independently encodes the same
 * three-way split (offset by one, correlating 1:1 across every matched ship),
 * which corroborates that armor is a CATEGORY and not a magnitude — but it still
 * does not name it. Naming these would be game knowledge, not data.
 */
function parseArmor(stages: Ship["limitBreakStages"]): Ship["armor"] {
  const base = stages[0]?.stats;
  const code = base != null && typeof base["armor"] === "number" ? base["armor"] : null;
  return code === null ? null : { code, label: null };
}

function parseFleetTech(ship: MrLarShip): Ship["fleetTech"] {
  const ft = ship.fleet_tech;
  if (!isRecord(ft)) return null;
  const build = (
    entry: unknown,
  ): { points: number; bonus: { stat: string; value: number; hulls: number[] } } | null => {
    if (!isRecord(entry)) return null;
    const pts = typeof entry["pts"] === "number" ? entry["pts"] : null;
    const stat = typeof entry["stat"] === "string" ? entry["stat"] : null;
    const value = typeof entry["value"] === "number" ? entry["value"] : null;
    const hulls = Array.isArray(entry["hulls"])
      ? (entry["hulls"].filter((n) => typeof n === "number") as number[])
      : [];
    if (pts === null || stat === null || value === null) return null;
    return { points: pts, bonus: { stat, value, hulls } };
  };
  const collect = build(ft["collect"]);
  const level = build(ft["level"]);
  const lbRaw = ft["limit_break"];
  const limitBreak = isRecord(lbRaw)
    ? (() => {
        const pts = typeof lbRaw["pts"] === "number" ? lbRaw["pts"] : null;
        const bonus = build(lbRaw);
        if (pts === null) return null;
        return { points: pts, bonus: bonus ? bonus.bonus : null };
      })()
    : null;
  return { collect, level, limitBreak };
}

/**
 * The retrofit, as DELTAS.
 *
 * Nothing here is applied to `baseStats`, `limitBreakStages` or `skillIds`. The
 * record stays PRE-RETROFIT and `basis.retrofitApplied` is a literal `false`, so
 * a consumer that wants the retrofitted ship has to apply these itself, on
 * purpose.
 *
 * The source is unusually clean — across all 107 retrofit ships there are zero
 * duplicate node ids, zero dangling parent references, zero cycles, and every
 * one of the 134 skill ids resolves. So this parser does not repair anything; it
 * asserts, and warns if the source ever stops being clean.
 */
/**
 * `retro` keys we deliberately model. Anything else is surfaced in
 * `unsupportedFields` so a new upstream field cannot slip in unnoticed.
 */
const MODELLED_RETRO_FIELDS = new Set([
  "id",
  "min_level",
  "min_lb",
  "power_bonus",
  "hull",
  "stats",
  "skills",
  "slots",
  "nodes",
  "ghost_equipment",
]);

/**
 * Node ids that sit on a dependency cycle, found with an iterative colour-marking
 * DFS (white / grey / black). Reported, never repaired.
 */
function findCyclicNodeIds(nodes: readonly RetrofitNode[]): string[] {
  const parents = new Map(nodes.map((n) => [n.nodeId, n.parentNodeIds]));
  const state = new Map<string, "visiting" | "done">();
  const cyclic = new Set<string>();

  for (const root of nodes) {
    if (state.get(root.nodeId) === "done") continue;
    // `enter` marks the node grey on the way down; the paired `exit` frame blacks
    // it out on the way back up, so a grey hit is a true back-edge, not a diamond.
    const stack: Array<{ id: string; enter: boolean }> = [{ id: root.nodeId, enter: true }];
    while (stack.length > 0) {
      const frame = stack.pop()!;
      if (!frame.enter) {
        state.set(frame.id, "done");
        continue;
      }
      const seen = state.get(frame.id);
      if (seen === "done") continue;
      if (seen === "visiting") {
        cyclic.add(frame.id);
        continue;
      }
      state.set(frame.id, "visiting");
      stack.push({ id: frame.id, enter: false });
      for (const parent of parents.get(frame.id) ?? []) {
        // A dangling parent is a missing-parent problem, not a cycle.
        if (!parents.has(parent)) continue;
        if (state.get(parent) === "visiting") cyclic.add(parent);
        else if (state.get(parent) !== "done") stack.push({ id: parent, enter: true });
      }
    }
  }
  return [...cyclic].sort();
}

function parseRetrofit(
  ship: MrLarShip,
  hullId: number,
  cost: unknown,
  warn: (message: string) => void,
): Ship["retrofit"] {
  if (!isRecord(ship.retro)) {
    return { hasRetrofit: (ship.flags & SHIP_FLAG_RETRO) !== 0, effects: null };
  }
  const r = ship.retro as Record<string, unknown>;

  const info: Ship["retrofit"] = { hasRetrofit: true, effects: null };
  if (typeof r["id"] === "number") info.retrofitId = r["id"];
  if (typeof r["min_level"] === "number") info.minLevel = r["min_level"];
  if (typeof r["min_lb"] === "number") info.minLimitBreak = r["min_lb"];

  /* -- stat bonuses ------------------------------------------------------- */
  // ONLY `retro.stats.flat` is a bonus. Every other key on `retro.stats` is a
  // hull-conversion REBASE (a new base stat block plus growth for the converted
  // hull) or a nested alternate form (`ddg_m`). Merging those in would
  // double-count a rebase as a bonus — Mogami's `hp: 1840` is her retrofitted
  // BASE, not a +1840 bonus. So they are named and left alone.
  const statsRaw = isRecord(r["stats"]) ? (r["stats"] as Record<string, unknown>) : {};
  const flat = isRecord(statsRaw["flat"]) ? (statsRaw["flat"] as Record<string, unknown>) : {};

  const statBonuses: RetrofitStatBonus[] = [];
  const unsupportedStatFields: string[] = [];
  for (const [key, value] of Object.entries(flat)) {
    const stat = StatCode.safeParse(key);
    if (!stat.success) {
      // A stat code outside the canonical vocabulary is REPORTED, never mapped
      // onto a neighbouring code.
      unsupportedStatFields.push(`flat.${key}`);
      warn(`retrofit: stat bonus uses unsupported stat code "${key}"`);
      continue;
    }
    if (typeof value !== "number" || !Number.isFinite(value)) {
      unsupportedStatFields.push(`flat.${key}`);
      warn(`retrofit: stat bonus "${key}" is not a finite number`);
      continue;
    }
    statBonuses.push({ stat: stat.data, value });
  }
  for (const key of Object.keys(statsRaw)) {
    if (key === "flat") continue;
    unsupportedStatFields.push(key);
  }
  statBonuses.sort((a, b) => a.stat.localeCompare(b.stat));
  unsupportedStatFields.sort();

  /* -- skill changes ------------------------------------------------------ */
  // The source states add vs replace outright; both ids are kept. A consumer
  // told only "the ship gains N" could not know it also LOSES M.
  const skillChanges: RetrofitSkillChange[] = [];
  const skillsRaw = Array.isArray(r["skills"]) ? r["skills"] : [];
  for (const entry of skillsRaw) {
    if (!isRecord(entry)) continue;
    const withId = entry["with"];
    if (typeof withId !== "number") {
      warn("retrofit: skill change has no `with` id; skipped");
      continue;
    }
    const replaceId = entry["replace"];
    if (typeof replaceId === "number") {
      skillChanges.push({ kind: "replaced", skillId: withId, replacesSkillId: replaceId });
    } else if (replaceId === null || replaceId === undefined) {
      skillChanges.push({ kind: "added", skillId: withId, replacesSkillId: null });
    } else {
      // The source stopped being expressible. The change is still RECORDED, as
      // `unknown` — dropping it would silently lose a skill the retrofit grants.
      // No record in the current corpus reaches this branch.
      skillChanges.push({ kind: "unknown", skillId: withId, replacesSkillId: null });
      warn(
        `retrofit: skill change for skill ${withId} has an unreadable \`replace\` (${typeof replaceId}); recorded as kind "unknown"`,
      );
    }
  }

  /* -- equipment slot changes --------------------------------------------- */
  const equipmentSlotChanges: RetrofitSlotChange[] = [];
  const slotsRaw = Array.isArray(r["slots"]) ? r["slots"] : [];
  slotsRaw.forEach((entry, i) => {
    if (!isRecord(entry)) return;
    const s = entry as Record<string, unknown>;
    // An empty `{}` means "this slot is untouched". It is not a change.
    if (Object.keys(s).length === 0) return;
    equipmentSlotChanges.push({
      slotIndex: i + 1,
      efficiencyDelta: typeof s["efficiency"] === "number" ? s["efficiency"] : null,
      mountDelta: typeof s["base"] === "number" ? s["base"] : null,
      preloadDelta: typeof s["preload"] === "number" ? s["preload"] : null,
      equipmentTypes: Array.isArray(s["types"])
        ? (s["types"].filter((n): n is number => typeof n === "number"))
        : null,
      defaultEquipmentId: typeof s["default_id"] === "number" ? s["default_id"] : null,
    });
  });

  /* -- ghost equipment ---------------------------------------------------- */
  const ghostEquipment: { equipmentId: number; level: number; efficiency: number }[] = [];
  const ghostRaw = Array.isArray(r["ghost_equipment"]) ? r["ghost_equipment"] : [];
  for (const entry of ghostRaw) {
    if (!isRecord(entry)) continue;
    const id = entry["id"];
    if (typeof id !== "number") continue;
    ghostEquipment.push({
      equipmentId: id,
      level: typeof entry["level"] === "number" ? entry["level"] : 0,
      efficiency: typeof entry["efficiency"] === "number" ? entry["efficiency"] : 1,
    });
  }

  /* -- the node graph ----------------------------------------------------- */
  // Costs live in a SEPARATE file (`data/ship_retro_cost.json`), keyed ship id ->
  // node letter. `descriptions` (in ships.json) and `items` (in the cost file)
  // are index-aligned per node: both are per-STAGE, and the two lengths agree for
  // every one of the 1225 nodes in the corpus. That alignment is what lets us zip
  // them; where it ever fails we keep the prose and report, rather than pairing a
  // description with somebody else's price.
  const costRows = isRecord(cost) ? (cost as Record<string, unknown>) : {};

  const nodes: RetrofitNode[] = [];
  const nodesRaw = Array.isArray(r["nodes"]) ? r["nodes"] : [];
  const seenNodeIds = new Set<string>();
  const duplicateNodeIds: string[] = [];
  for (const entry of nodesRaw) {
    if (!isRecord(entry)) continue;
    const letter = entry["letter"];
    if (typeof letter !== "string" || letter === "") {
      warn("retrofit: node has no `letter` id; skipped");
      continue;
    }
    if (seenNodeIds.has(letter)) {
      // Reported, and the duplicate is dropped rather than overwriting the first.
      duplicateNodeIds.push(letter);
      warn(`retrofit: duplicate node id "${letter}"; later node skipped`);
      continue;
    }
    seenNodeIds.add(letter);

    const requires = Array.isArray(entry["requires"])
      ? entry["requires"].filter((p): p is string => typeof p === "string")
      : [];

    // PROSE, per stage. Preserved verbatim, NEVER parsed.
    const descriptions: string[][] = Array.isArray(entry["descriptions"])
      ? entry["descriptions"].map((d) =>
          Array.isArray(d) ? d.filter((x): x is string => typeof x === "string") : [],
        )
      : [];

    const costRow = isRecord(costRows[letter])
      ? (costRows[letter] as Record<string, unknown>)
      : null;
    const itemsPerStage: RetrofitItemCost[][] = Array.isArray(costRow?.["items"])
      ? (costRow["items"] as unknown[]).map((stage) =>
          Array.isArray(stage)
            ? stage
                .filter(isRecord)
                .flatMap((it) => {
                  const id = it["id"];
                  const amount = it["amount"];
                  if (typeof id !== "number" || typeof amount !== "number") return [];
                  return [{ itemId: id, amount }];
                })
                .sort((a, b) => a.itemId - b.itemId)
            : [],
        )
      : [];

    if (costRow === null) {
      warn(`retrofit: node "${letter}" has no cost row; requirements unavailable`);
    } else if (itemsPerStage.length !== descriptions.length) {
      warn(
        `retrofit: node "${letter}" has ${descriptions.length} description stage(s) but ${itemsPerStage.length} cost stage(s); items left off the unmatched stages`,
      );
    }

    // One stage per description entry. The costs are zipped in only where the two
    // agree, so a length mismatch loses the price, never misattributes it.
    const stageCount = Math.max(descriptions.length, itemsPerStage.length);
    const stages: RetrofitNodeStage[] = [];
    for (let i = 0; i < stageCount; i += 1) {
      stages.push({
        stage: i + 1,
        descriptions: descriptions[i] ?? [],
        items: itemsPerStage.length === descriptions.length ? (itemsPerStage[i] ?? []) : [],
      });
    }

    nodes.push({
      nodeId: letter,
      name: typeof entry["name"] === "string" ? entry["name"] : "",
      // Sorted so the graph is byte-stable regardless of source ordering.
      parentNodeIds: [...requires].sort(),
      minLevel: typeof entry["min_level"] === "number" ? entry["min_level"] : 0,
      minLimitBreak: typeof entry["min_lb"] === "number" ? entry["min_lb"] : 0,
      position: {
        x: typeof entry["x"] === "number" ? entry["x"] : 0,
        y: typeof entry["y"] === "number" ? entry["y"] : 0,
      },
      iconRef: typeof entry["icon"] === "string" ? entry["icon"] : null,
      isInfinite: entry["is_infinite"] === true,
      stages,
      requirements:
        costRow === null
          ? null
          : {
              coins: typeof costRow["coins"] === "number" ? costRow["coins"] : null,
              duplicateCopies:
                typeof costRow["copies"] === "number" ? costRow["copies"] : null,
            },
    });
  }
  // Deterministic order: by node id. The source's array order and the `x`/`y`
  // grid are layout, not ordering, and must not be relied on for identity.
  nodes.sort((a, b) => a.nodeId.localeCompare(b.nodeId));

  // A parent that does not exist is a broken graph. Report it; do not invent it.
  const missingParentNodeIds: string[] = [];
  for (const node of nodes) {
    for (const parent of node.parentNodeIds) {
      if (!seenNodeIds.has(parent)) {
        missingParentNodeIds.push(parent);
        warn(`retrofit: node "${node.nodeId}" requires unknown node "${parent}"`);
      }
    }
  }

  // Cycles are REPORTED, never broken: a retrofit graph that cannot be completed
  // is a source bug, and silently cutting an edge would hide it. Iterative DFS
  // with an explicit stack — the graphs are tiny, but recursion on unvalidated
  // source data is a bad habit.
  const cyclicNodeIds = findCyclicNodeIds(nodes);
  for (const id of cyclicNodeIds) {
    warn(`retrofit: node "${id}" participates in a dependency cycle`);
  }

  /* -- hull change -------------------------------------------------------- */
  // Nine ships change hull on retrofit (Fusou BB -> BBV, An Shan DD -> DDGv...).
  // Recorded, never applied — and `formationSide` is DERIVED from the hull, so
  // applying it later is not a one-field change.
  const newHull = r["hull"];
  const hullChange =
    typeof newHull === "number" && newHull !== hullId
      ? { from: resolveCatalog(HULL_TYPES, hullId), to: resolveCatalog(HULL_TYPES, newHull) }
      : null;

  /* -- summary ------------------------------------------------------------ */
  // Every total is derived from the node/delta data above — never from prose.
  const totalStatBonuses: Record<string, number> = {};
  for (const bonus of statBonuses) {
    totalStatBonuses[bonus.stat] = (totalStatBonuses[bonus.stat] ?? 0) + bonus.value;
  }

  const totalItems: Record<string, number> = {};
  let stageCount = 0;
  let totalCoins: number | null = null;
  let totalDuplicateCopies: number | null = null;
  for (const node of nodes) {
    stageCount += node.stages.length;
    for (const stage of node.stages) {
      for (const item of stage.items) {
        const key = String(item.itemId);
        totalItems[key] = (totalItems[key] ?? 0) + item.amount;
      }
    }
    // `coins` is a per-NODE scalar even when the node has several stages, and the
    // source never says it is charged per stage. Counted once, exactly as stated.
    if (node.requirements?.coins != null) {
      totalCoins = (totalCoins ?? 0) + node.requirements.coins;
    }
    if (node.requirements?.duplicateCopies != null) {
      totalDuplicateCopies = (totalDuplicateCopies ?? 0) + node.requirements.duplicateCopies;
    }
  }

  const unsupportedFields = Object.keys(r)
    .filter((k) => !MODELLED_RETRO_FIELDS.has(k))
    .sort();

  info.effects = {
    minLevel: typeof r["min_level"] === "number" ? r["min_level"] : 0,
    minLimitBreak: typeof r["min_lb"] === "number" ? r["min_lb"] : 0,
    powerBonus: typeof r["power_bonus"] === "number" ? r["power_bonus"] : null,
    retrofitShipId: typeof r["id"] === "number" ? r["id"] : null,
    hullChange,
    statBonuses,
    skillChanges,
    equipmentSlotChanges,
    ghostEquipment,
    nodes,
    unsupportedStatFields,
    unsupportedFields,
    graph: {
      duplicateNodeIds: [...duplicateNodeIds].sort(),
      missingParentNodeIds: [...new Set(missingParentNodeIds)].sort(),
      cyclicNodeIds,
    },
    summary: {
      nodeCount: nodes.length,
      stageCount,
      totalStatBonuses,
      addedSkillIds: skillChanges
        .filter((s) => s.kind === "added")
        .map((s) => s.skillId)
        .sort((a, b) => a - b),
      replacementSkillIds: skillChanges
        .filter((s) => s.kind === "replaced")
        .map((s) => s.skillId)
        .sort((a, b) => a - b),
      replacedSkillIds: skillChanges
        .filter((s) => s.kind === "replaced")
        .flatMap((s) => (s.replacesSkillId === null ? [] : [s.replacesSkillId]))
        .sort((a, b) => a - b),
      slotsChanged: equipmentSlotChanges.length,
      totalCoins,
      totalDuplicateCopies,
      totalItems,
    },
  };

  if (unsupportedStatFields.length > 0) {
    warn(
      `retrofit: ${unsupportedStatFields.length} unmodelled retro.stats field(s) [${unsupportedStatFields.join(", ")}] — a hull-conversion rebase or a nested alternate form, NOT a stat bonus`,
    );
  }

  return info;
}

const MRLAR_SHIPS_PATH = "data/ships.json";
const MRLAR_EQUIP_PATH = "data/equipments.json";
const MRLAR_SKILLS_PATH = "data/skills.json";
const MRLAR_AUGMENTS_PATH = "data/augments.json";
const MRLAR_SHIP_RETRO_COST_PATH = "data/ship_retro_cost.json";
const MRLAR_SHIP_ALIASES_PATH = "meta/ship_aliases.json";
const MRLAR_EQUIP_ALIASES_PATH = "meta/equip_aliases.json";
const RAWEN_SHIP_TEMPLATE_PATH = "EN/sharecfgdata/ship_data_template.json";
const RAWEN_SHIP_STATS_PATH = "EN/sharecfgdata/ship_data_statistics.json";
const RAWEN_EQUIP_TEMPLATE_PATH = "EN/sharecfgdata/equip_data_template.json";
const RAWEN_EQUIP_STATS_PATH = "EN/sharecfgdata/equip_data_statistics.json";
const RAWEN_SKILL_PATH = "EN/ShareCfg/skill_data_template.json";
const RAWEN_SHIP_BY_TYPE_PATH = "EN/ShareCfg/ship_data_by_type.json";
const FERNANDO_SHIP_PATH = "ship.json";
const FERNANDO_EQUIP_PATH = "equipment.json";
const FERNANDO_SKILL_PATH = "skill.json";

function prov(
  source: FieldProvenance["source"],
  sourcePath: string,
  sourceId: string | undefined,
  commit: string | undefined,
): FieldProvenance {
  const p: FieldProvenance = { source, sourcePath };
  if (sourceId !== undefined) p.sourceId = sourceId;
  if (commit !== undefined) p.sourceCommit = commit;
  return p;
}

// ---------- normalization result ----------

export interface NormalizationResult {
  readonly ships: Ship[];
  readonly equipment: Equipment[];
  readonly skills: Skill[];
  readonly augments: Augment[];
  readonly conflicts: ConflictRecord[];
  readonly unmatched: UnmatchedRecord[];
  readonly invalidReferences: InvalidReference[];
}

// ---------- ships ----------

interface FernandoShipIndex {
  readonly byId: Map<number, import("./loaders.ts").FernandoShip>;
  readonly byGid: Map<number, import("./loaders.ts").FernandoShip>;
  readonly byName: Map<string, import("./loaders.ts").FernandoShip[]>;
  readonly consumed: Set<number>;
}

function buildFernandoShipIndex(fernando: LoadedSources["fernando"]): FernandoShipIndex | null {
  if (!fernando) return null;
  const byId = new Map<number, import("./loaders.ts").FernandoShip>();
  const byGid = new Map<number, import("./loaders.ts").FernandoShip>();
  const byName = new Map<string, import("./loaders.ts").FernandoShip[]>();
  for (const s of fernando.ships) {
    byId.set(s.id, s);
    byGid.set(s.gid, s);
    const bucket = byName.get(s.name) ?? [];
    bucket.push(s);
    byName.set(s.name, bucket);
  }
  return { byId, byGid, byName, consumed: new Set<number>() };
}

export function normalizeShips(sources: LoadedSources): {
  ships: Ship[];
  conflicts: ConflictRecord[];
  unmatched: UnmatchedRecord[];
  fernandoIndex: FernandoShipIndex | null;
} {
  const { mrlar, rawEn, lycoris, fernando } = sources;
  const conflicts: ConflictRecord[] = [];
  const unmatched: UnmatchedRecord[] = [];
  const ships: Ship[] = [];
  const seen = new Set<string>();
  const fernandoIndex = buildFernandoShipIndex(fernando);

  const aliasByGid = new Map<string, string[]>();
  for (const [mrlarId, entry] of Object.entries(mrlar.shipAliases)) {
    const mship = mrlar.ships[mrlarId];
    if (!mship) continue;
    aliasByGid.set(String(mship.gid), entry.aliases);
  }

  for (const [mrlarId, mrShip] of Object.entries(mrlar.ships)) {
    const canonicalId = String(mrShip.gid);
    if (seen.has(canonicalId)) {
      conflicts.push({
        kind: "duplicate-canonical-id",
        entityType: "ship",
        canonicalId,
        message: `duplicate canonical ship id ${canonicalId} — MrLar key=${mrlarId}`,
      });
      continue;
    }
    seen.add(canonicalId);

    const sourceIds: SourceIdentifiers = { mrlar: String(mrShip.id) };

    // Lycoris match by gid == Lycoris string id
    if (lycoris.ships[canonicalId]) {
      sourceIds.lycoris = canonicalId;
    }

    // Fernando match: prefer gid, fall back to id (they should agree)
    let fernandoShip: import("./loaders.ts").FernandoShip | undefined;
    if (fernandoIndex) {
      const byGid = fernandoIndex.byGid.get(mrShip.gid);
      if (byGid) {
        fernandoShip = byGid;
      } else {
        const byId = fernandoIndex.byId.get(mrShip.id);
        if (byId && byId.gid === mrShip.gid) fernandoShip = byId;
      }
      if (fernandoShip) {
        sourceIds.fernando = String(fernandoShip.id);
        fernandoIndex.consumed.add(fernandoShip.id);
      }
    }

    // Raw EN match: use Fernando's sid list if we have it, else try
    // `${gid}${lb}` for lb=1..4
    const rawEnCandidateIds = fernandoShip?.sid
      ? fernandoShip.sid.map((n) => String(n))
      : [1, 2, 3, 4].map((lb) => `${mrShip.gid}${lb}`);
    const rawEnMatched: string[] = [];
    for (const cand of rawEnCandidateIds) {
      if (rawEn.shipTemplate[cand] || rawEn.shipStatistics[cand]) {
        rawEnMatched.push(cand);
      }
    }
    if (rawEnMatched.length > 0) sourceIds.azurLaneTools = rawEnMatched;

    // Provenance map — record what field came from where.
    const provenance: ProvenanceMap = {};
    const add = (field: string, entry: FieldProvenance) => {
      const existing = provenance[field] ?? [];
      existing.push(entry);
      provenance[field] = existing;
    };
    add("id", prov("mrlar-azur-lane-data", MRLAR_SHIPS_PATH, mrlarId, mrlar.commit));
    add(
      "names.en",
      prov("mrlar-azur-lane-data", MRLAR_SHIPS_PATH, mrlarId, mrlar.commit),
    );
    add(
      "hullType",
      prov("mrlar-azur-lane-data", MRLAR_SHIPS_PATH, mrlarId, mrlar.commit),
    );
    // The side comes from the game's own per-hull `team_type`, so its provenance
    // is the raw EN config keyed by HULL id — not the MrLar ship record.
    add("formationSide", {
      ...prov(
        "azur-lane-tools-data",
        RAWEN_SHIP_BY_TYPE_PATH,
        String(mrShip.hull),
        rawEn.commit,
      ),
      transformation: "team_type of the ship's hull type",
    });
    add(
      "faction",
      prov("mrlar-azur-lane-data", MRLAR_SHIPS_PATH, mrlarId, mrlar.commit),
    );
    add(
      "rarity",
      prov("mrlar-azur-lane-data", MRLAR_SHIPS_PATH, mrlarId, mrlar.commit),
    );
    add(
      "classification",
      prov("mrlar-azur-lane-data", MRLAR_SHIPS_PATH, mrlarId, mrlar.commit),
    );
    // The three legacy fields carry their BASIS in their provenance, so the
    // stage a value came from travels with the value itself.
    add("skillIds", {
      ...prov("mrlar-azur-lane-data", MRLAR_SHIPS_PATH, mrlarId, mrlar.commit),
      transformation: "skills[] at the MAX limit-break stage (basis: max-limit-break)",
    });
    add("equipmentSlots", {
      ...prov("mrlar-azur-lane-data", MRLAR_SHIPS_PATH, mrlarId, mrlar.commit),
      transformation: "slots[] at the MAX limit-break stage (basis: max-limit-break)",
    });
    add("baseStats", {
      ...prov("mrlar-azur-lane-data", MRLAR_SHIPS_PATH, mrlarId, mrlar.commit),
      transformation: "stats[] at limit break 0 (basis: limit-break-0)",
    });
    add("limitBreakStages", {
      ...prov("mrlar-azur-lane-data", MRLAR_SHIPS_PATH, mrlarId, mrlar.commit),
      transformation:
        "lb_data[] joined index-wise with stats[]/slots[]/skills[]; stage identity from lb_data[].id; max_level sentinel 0 -> levelCap null",
    });
    add("armor", {
      ...prov("mrlar-azur-lane-data", MRLAR_SHIPS_PATH, mrlarId, mrlar.commit),
      transformation: "stats[0].armor kept as a CODE; label mapping deferred (no local source names it)",
    });
    add(
      "retrofit",
      prov("mrlar-azur-lane-data", MRLAR_SHIPS_PATH, mrlarId, mrlar.commit),
    );
    // The retrofit's COSTS come from a second MrLar file, so they carry their own
    // provenance rather than hiding behind the ships.json entry above.
    if (isRecord(mrlar.shipRetroCost[mrlarId])) {
      add("retrofit", {
        ...prov("mrlar-azur-lane-data", MRLAR_SHIP_RETRO_COST_PATH, mrlarId, mrlar.commit),
        transformation:
          "retrofit.effects.nodes[].requirements (coins, copies) and .stages[].items, joined to ships.json retro.nodes by node letter",
      });
    }

    // Cross-source provenance for name.en if raw EN or Fernando confirms it
    if (rawEnMatched.length > 0) {
      for (const rid of rawEnMatched) {
        const rs = rawEn.shipStatistics[rid];
        if (rs) {
          add(
            "names.en",
            prov("azur-lane-tools-data", RAWEN_SHIP_STATS_PATH, rid, rawEn.commit),
          );
          break;
        }
      }
    }
    if (fernandoShip) {
      add(
        "names.en",
        prov("fernando-azur-lane", FERNANDO_SHIP_PATH, String(fernandoShip.id), fernando?.commit),
      );
    }
    if (sourceIds.lycoris) {
      add("names.en", prov("lycoris-package", "data/ships.json", canonicalId, undefined));
    }

    const warnings: string[] = [];

    // Cross-source hull/nation/rarity check
    if (fernandoShip) {
      if (fernandoShip.type !== mrShip.hull) {
        conflicts.push({
          kind: "value-mismatch",
          entityType: "ship",
          canonicalId,
          field: "hullType",
          sources: {
            "mrlar-azur-lane-data": { id: mrShip.hull, code: HULL_TYPES[mrShip.hull] ?? "unknown" },
            "fernando-azur-lane": {
              id: fernandoShip.type,
              code: HULL_TYPES[fernandoShip.type] ?? "unknown",
            },
          },
          message: `hull type disagrees between MrLar (${mrShip.hull}) and Fernando (${fernandoShip.type})`,
        });
      }
      if (fernandoShip.nationality !== mrShip.nation) {
        conflicts.push({
          kind: "value-mismatch",
          entityType: "ship",
          canonicalId,
          field: "faction",
          sources: {
            "mrlar-azur-lane-data": { id: mrShip.nation, code: NATIONS[mrShip.nation] ?? "unknown" },
            "fernando-azur-lane": {
              id: fernandoShip.nationality,
              code: NATIONS[fernandoShip.nationality] ?? "unknown",
            },
          },
          message: `faction disagrees between MrLar (${mrShip.nation}) and Fernando (${fernandoShip.nationality})`,
        });
      }
      if (fernandoShip.rarity !== mrShip.rarity) {
        conflicts.push({
          kind: "value-mismatch",
          entityType: "ship",
          canonicalId,
          field: "rarity",
          sources: {
            "mrlar-azur-lane-data": {
              id: mrShip.rarity,
              code: RARITIES[mrShip.rarity] ?? "unknown",
            },
            "fernando-azur-lane": {
              id: fernandoShip.rarity,
              code: RARITIES[fernandoShip.rarity] ?? "unknown",
            },
          },
          message: `rarity disagrees between MrLar (${mrShip.rarity}) and Fernando (${fernandoShip.rarity})`,
        });
      }
    }

    if (rawEnMatched.length === 0) {
      warnings.push(
        `no raw EN template match for ship gid=${canonicalId} (checked ${rawEnCandidateIds.join(",")})`,
      );
    }

    const names: Ship["names"] = {};
    names.en = mrShip.name;
    if (mrShip.global_name) names.global = mrShip.global_name;
    const lyc = lycoris.ships[canonicalId];
    if (lyc?.names) {
      if (lyc.names.jp && !names.jp) names.jp = lyc.names.jp;
      if (lyc.names.cn && !names.cn) names.cn = lyc.names.cn;
      if (lyc.names.code) names.code = lyc.names.code;
    }

    const aliasList = aliasByGid.get(canonicalId) ?? [];
    const shipRecordAliases = asStringArray(mrShip.aliases);
    const aliases = Array.from(new Set([...aliasList, ...shipRecordAliases])).sort();

    const cls = shipClassification(mrShip);

    const formationSide = formationSideFor(mrShip.hull, rawEn.shipDataByType);
    if (formationSide === "unsupported") {
      warnings.push(
        `hull ${mrShip.hull} has no usable team_type in ${RAWEN_SHIP_BY_TYPE_PATH}; formation side is unsupported`,
      );
    }

    // Every limit-break stage the source states. This is the honest record: each
    // stage carries its OWN stats, slots and skills, so nothing downstream has to
    // pair fields that came from different stages.
    const limitBreakStages = parseLimitBreakStages(mrShip, (m) => warnings.push(m));
    const baseStage = limitBreakStages[0] ?? null;
    const maxStage = limitBreakStages[limitBreakStages.length - 1] ?? null;

    // The top-level fields are PRESERVED exactly as they were, so no existing
    // consumer breaks — including their disagreement about which stage they came
    // from. `basis` is what makes that disagreement impossible to miss.
    const basis: Ship["basis"] = {
      baseStats: "limit-break-0",
      equipmentSlots: "max-limit-break",
      skillIds: "max-limit-break",
      // Computed, not declared: with a single stage (the training Bulins) LB0 IS
      // the max stage, so there is nothing to mix.
      mixed: limitBreakStages.length > 1,
      // Every stat, slot and skill on this record is PRE-RETROFIT. The retrofit
      // is normalized as DELTAS under `retrofit.effects` and is never applied.
      retrofitApplied: false,
    };

    const ship: Ship = {
      id: canonicalId,
      sourceIds,
      names,
      aliases,
      classification: cls,
      hullType: resolveCatalog(HULL_TYPES, mrShip.hull),
      formationSide,
      faction: resolveCatalog(NATIONS, mrShip.nation),
      rarity: resolveCatalog(RARITIES, mrShip.rarity),
      className: mrShip.class ?? null,
      subClassName: mrShip.sub_class ?? null,
      releaseTimestampMs: typeof mrShip.date === "number" ? mrShip.date : null,
      servers: asStringArray(mrShip.servers),
      skillIds: maxStage?.skillIds ?? [],
      equipmentSlots: maxStage?.equipmentSlots ?? [],
      baseStats: baseStage?.stats ?? null,
      basis,
      limitBreakStages,
      armor: parseArmor(limitBreakStages),
      fleetTech: parseFleetTech(mrShip),
      retrofit: parseRetrofit(
        mrShip,
        mrShip.hull,
        mrlar.shipRetroCost[mrlarId],
        (m) => warnings.push(m),
      ),
      uniqueAugmentId: typeof mrShip.unique_aug === "number" ? mrShip.unique_aug : null,
      skinIds: Array.isArray(mrShip.skins)
        ? mrShip.skins.filter((n): n is number => typeof n === "number")
        : [],
      iconRef: mrShip.icon ?? null,
      hasOathSkin: mrShip.oath_skin === true,
      provenance,
      warnings,
    };

    ships.push(ship);
  }

  // Unmatched Fernando ships
  if (fernandoIndex) {
    for (const fs of sources.fernando?.ships ?? []) {
      if (fernandoIndex.consumed.has(fs.id)) continue;
      unmatched.push({
        entityType: "ship",
        source: "fernando-azur-lane",
        sourceId: String(fs.id),
        name: fs.name,
        reason: `Fernando ship gid=${fs.gid} not present in MrLar`,
      });
    }
  }

  // Unmatched Lycoris ships (present in Lycoris but no MrLar entry with matching gid)
  const mrLarGids = new Set(Object.values(mrlar.ships).map((s) => String(s.gid)));
  for (const lyId of Object.keys(lycoris.ships)) {
    if (!mrLarGids.has(lyId)) {
      const ly = lycoris.ships[lyId];
      unmatched.push({
        entityType: "ship",
        source: "lycoris-package",
        sourceId: lyId,
        name: ly?.names?.en ?? null,
        reason: `Lycoris ship id=${lyId} not present in MrLar (gid mismatch)`,
      });
    }
  }

  ships.sort((a, b) => a.id.localeCompare(b.id));
  return { ships, conflicts, unmatched, fernandoIndex };
}

// ---------- equipment ----------

export function normalizeEquipment(
  sources: LoadedSources,
): { equipment: Equipment[]; conflicts: ConflictRecord[]; unmatched: UnmatchedRecord[] } {
  const { mrlar, rawEn, fernando } = sources;
  const conflicts: ConflictRecord[] = [];
  const unmatched: UnmatchedRecord[] = [];
  const seen = new Set<string>();
  const consumedFernando = new Set<string>();
  const equipment: Equipment[] = [];

  const equipAliasByCanonicalId = new Map<string, { name?: string; aliases: string[] }>();
  for (const [eid, entry] of Object.entries(mrlar.equipAliases)) {
    equipAliasByCanonicalId.set(eid, entry);
  }

  for (const [mrlarKey, eq] of Object.entries(mrlar.equipments)) {
    const canonicalId = String(eq.id);
    if (seen.has(canonicalId)) {
      conflicts.push({
        kind: "duplicate-canonical-id",
        entityType: "equipment",
        canonicalId,
        message: `duplicate canonical equipment id ${canonicalId} — MrLar key=${mrlarKey}`,
      });
      continue;
    }
    seen.add(canonicalId);

    const sourceIds: SourceIdentifiers = { mrlar: canonicalId };

    // Fernando: same key namespace, direct lookup
    const fer = fernando?.equipment[canonicalId];
    if (fer) {
      sourceIds.fernando = canonicalId;
      consumedFernando.add(canonicalId);
    }

    // Raw EN equip_data_template + equip_data_statistics.
    // MrLar equipment id is the "level 1" template id; verify presence.
    const rawEnMatches: string[] = [];
    if (rawEn.equipTemplate[canonicalId]) rawEnMatches.push(canonicalId);
    if (rawEnMatches.length > 0) sourceIds.azurLaneTools = rawEnMatches;

    const warnings: string[] = [];
    if (rawEnMatches.length === 0) {
      warnings.push(`no raw EN template id ${canonicalId}`);
    }

    // Cross-source rarity/type check
    if (fer) {
      if (fer.type !== eq.type) {
        conflicts.push({
          kind: "value-mismatch",
          entityType: "equipment",
          canonicalId,
          field: "type",
          sources: {
            "mrlar-azur-lane-data": { id: eq.type, code: EQUIPMENT_TYPES[eq.type] ?? "unknown" },
            "fernando-azur-lane": {
              id: fer.type,
              code: EQUIPMENT_TYPES[fer.type] ?? "unknown",
            },
          },
          message: `equipment type disagrees for canonical id ${canonicalId}`,
        });
      }
      if (fer.rarity !== eq.rarity) {
        conflicts.push({
          kind: "value-mismatch",
          entityType: "equipment",
          canonicalId,
          field: "rarity",
          sources: {
            "mrlar-azur-lane-data": { id: eq.rarity, code: RARITIES[eq.rarity] ?? "unknown" },
            "fernando-azur-lane": {
              id: fer.rarity,
              code: RARITIES[fer.rarity] ?? "unknown",
            },
          },
          message: `equipment rarity disagrees for canonical id ${canonicalId}`,
        });
      }
    }

    const provenance: ProvenanceMap = {};
    const add = (field: string, entry: FieldProvenance) => {
      const existing = provenance[field] ?? [];
      existing.push(entry);
      provenance[field] = existing;
    };
    add("id", prov("mrlar-azur-lane-data", MRLAR_EQUIP_PATH, canonicalId, mrlar.commit));
    add(
      "names.en",
      prov("mrlar-azur-lane-data", MRLAR_EQUIP_PATH, canonicalId, mrlar.commit),
    );
    add(
      "type",
      prov("mrlar-azur-lane-data", MRLAR_EQUIP_PATH, canonicalId, mrlar.commit),
    );
    add(
      "rarity",
      prov("mrlar-azur-lane-data", MRLAR_EQUIP_PATH, canonicalId, mrlar.commit),
    );
    add(
      "faction",
      prov("mrlar-azur-lane-data", MRLAR_EQUIP_PATH, canonicalId, mrlar.commit),
    );
    add(
      "stats",
      prov("mrlar-azur-lane-data", MRLAR_EQUIP_PATH, canonicalId, mrlar.commit),
    );
    add(
      "skillIds",
      prov("mrlar-azur-lane-data", MRLAR_EQUIP_PATH, canonicalId, mrlar.commit),
    );
    if (rawEnMatches.length > 0) {
      add(
        "type",
        prov("azur-lane-tools-data", RAWEN_EQUIP_TEMPLATE_PATH, canonicalId, rawEn.commit),
      );
      add(
        "names.en",
        prov(
          "azur-lane-tools-data",
          RAWEN_EQUIP_STATS_PATH,
          canonicalId,
          rawEn.commit,
        ),
      );
    }
    if (fer) {
      add(
        "names.en",
        prov("fernando-azur-lane", FERNANDO_EQUIP_PATH, canonicalId, fernando?.commit),
      );
    }

    const aliasEntry = equipAliasByCanonicalId.get(canonicalId);
    const aliasList = aliasEntry ? aliasEntry.aliases : [];
    const eqRecordAliases = asStringArray(eq.aliases);
    const aliases = Array.from(new Set([...aliasList, ...eqRecordAliases])).sort();

    const stats = Array.isArray(eq.stats)
      ? eq.stats
          .filter((s) => isRecord(s))
          .map((s) => ({
            stat: typeof s.stat === "string" ? s.stat : "unknown",
            values: Array.isArray(s.values)
              ? s.values.filter((n): n is number => typeof n === "number")
              : [],
          }))
      : [];

    // Structured weapon combat facts, for non-aircraft weapons only. Source
    // facts, no formulas — see equipment-weapon.ts.
    const weaponPerformance = buildWeaponPerformance(eq.weapon, eq.max) ?? undefined;
    if (weaponPerformance !== undefined) {
      add(
        "weaponPerformance",
        prov("mrlar-azur-lane-data", MRLAR_EQUIP_PATH, canonicalId, mrlar.commit),
      );
    }

    // Structured aircraft facts, for aircraft weapons only (plane body +
    // payload). Source facts, no airstrike math — see equipment-aircraft.ts.
    const aircraftPerformance =
      buildAircraftPerformance(
        eq.weapon,
        eq.armaments,
        EQUIPMENT_TYPES[eq.type] ?? null,
        eq.max,
      ) ?? undefined;
    if (aircraftPerformance !== undefined) {
      add(
        "aircraftPerformance",
        prov("mrlar-azur-lane-data", MRLAR_EQUIP_PATH, canonicalId, mrlar.commit),
      );
    }

    const record: Equipment = {
      id: canonicalId,
      sourceIds,
      names: { en: eq.name },
      aliases,
      type: resolveCatalog(EQUIPMENT_TYPES, eq.type),
      rarity: resolveCatalog(RARITIES, eq.rarity),
      faction: resolveCatalog(NATIONS, eq.nation),
      maxLevel: eq.max,
      hullRestriction: Array.isArray(eq.hull_restriction) ? eq.hull_restriction : [],
      equippableMain: Array.isArray(eq.equippable_main) ? eq.equippable_main : [],
      equippableSub: Array.isArray(eq.equippable_sub) ? eq.equippable_sub : [],
      stats,
      skillIds: Array.isArray(eq.skills) ? eq.skills : [],
      hasWeapon: isRecord(eq.weapon),
      hasAircraft: isRecord(eq.weapon) && (eq.weapon as Record<string, unknown>).aircraft === true,
      weaponPerformance,
      aircraftPerformance,
      labels: flattenLabels(eq.labels),
      speciality: eq.speciality ?? "",
      tech: eq.tech,
      limitGroup: eq.limit_group,
      obtainable: eq.obtainable === true,
      important: eq.important === true,
      iconRef: eq.icon ?? null,
      provenance,
      warnings,
    };

    equipment.push(record);
  }

  // Unmatched Fernando equipment
  if (fernando) {
    for (const [ferKey, fer] of Object.entries(fernando.equipment)) {
      if (consumedFernando.has(ferKey)) continue;
      unmatched.push({
        entityType: "equipment",
        source: "fernando-azur-lane",
        sourceId: ferKey,
        name: fer.name,
        reason: `Fernando equipment id=${ferKey} not present in MrLar`,
      });
    }
  }

  equipment.sort((a, b) => a.id.localeCompare(b.id));
  return { equipment, conflicts, unmatched };
}

// ---------- skills ----------

export function normalizeSkills(
  sources: LoadedSources,
): { skills: Skill[]; conflicts: ConflictRecord[]; unmatched: UnmatchedRecord[] } {
  const { mrlar, rawEn, fernando } = sources;
  const conflicts: ConflictRecord[] = [];
  const unmatched: UnmatchedRecord[] = [];
  const seen = new Set<string>();
  const consumedFernando = new Set<string>();
  const consumedRawEn = new Set<string>();
  const skills: Skill[] = [];

  // Primary pass: MrLar (rich schema).
  for (const [mrlarKey, sk] of Object.entries(mrlar.skills)) {
    const canonicalId = String(sk.id);
    if (seen.has(canonicalId)) {
      conflicts.push({
        kind: "duplicate-canonical-id",
        entityType: "skill",
        canonicalId,
        message: `duplicate canonical skill id ${canonicalId} — MrLar key=${mrlarKey}`,
      });
      continue;
    }
    seen.add(canonicalId);

    const sourceIds: SourceIdentifiers = { mrlar: canonicalId };
    if (fernando && fernando.skill[canonicalId]) {
      sourceIds.fernando = canonicalId;
      consumedFernando.add(canonicalId);
    }
    if (rawEn.skill[canonicalId]) {
      sourceIds.azurLaneTools = [canonicalId];
      consumedRawEn.add(canonicalId);
    }

    const provenance: ProvenanceMap = {};
    const add = (field: string, entry: FieldProvenance) => {
      const existing = provenance[field] ?? [];
      existing.push(entry);
      provenance[field] = existing;
    };
    add("id", prov("mrlar-azur-lane-data", MRLAR_SKILLS_PATH, canonicalId, mrlar.commit));
    add("name", prov("mrlar-azur-lane-data", MRLAR_SKILLS_PATH, canonicalId, mrlar.commit));
    add(
      "description",
      prov("mrlar-azur-lane-data", MRLAR_SKILLS_PATH, canonicalId, mrlar.commit),
    );
    add("type", prov("mrlar-azur-lane-data", MRLAR_SKILLS_PATH, canonicalId, mrlar.commit));
    add("maxLevel", prov("mrlar-azur-lane-data", MRLAR_SKILLS_PATH, canonicalId, mrlar.commit));
    if (rawEn.skill[canonicalId]) {
      add(
        "name",
        prov("azur-lane-tools-data", RAWEN_SKILL_PATH, canonicalId, rawEn.commit),
      );
      add(
        "description",
        prov("azur-lane-tools-data", RAWEN_SKILL_PATH, canonicalId, rawEn.commit),
      );
    }
    if (fernando && fernando.skill[canonicalId]) {
      add(
        "name",
        prov("fernando-azur-lane", FERNANDO_SKILL_PATH, canonicalId, fernando.commit),
      );
    }

    const values = Array.isArray(sk.values) ? sk.values : [];
    // Bind $N -> values[N-1] and classify every token. Structural irregularities
    // become warnings; nothing is repaired and no meaning is inferred.
    const bound = buildSkillParameters(sk.description, values, sk.max);
    if (bound.parameters.length > 0) {
      add("parameters", {
        ...prov("mrlar-azur-lane-data", MRLAR_SKILLS_PATH, canonicalId, mrlar.commit),
        transformation: "description $N placeholders bound to values[] slots, tokens classified",
      });
    }

    // Conservative, high-confidence self stat buffs, INFERRED from the English
    // description. Not structured game data — the magnitude is never read from
    // the text, only bound to an existing parameter index.
    const inferred = extractStatBuffs(sk.description, bound.parameters);
    if (inferred.effects.length > 0) {
      add("inferredEffects", {
        ...prov("mrlar-azur-lane-data", MRLAR_SKILLS_PATH, canonicalId, mrlar.commit),
        transformation:
          "inferred from English description text (self stat-buff extractor); magnitude resolved via parameterIndex",
      });
    }

    const record: Skill = {
      id: canonicalId,
      sourceIds,
      name: sk.name,
      description: sk.description,
      opsiDescription: sk.opsi_description,
      type: resolveCatalog(SKILL_TYPES, sk.type),
      maxLevel: sk.max,
      values,
      opsiValues: Array.isArray(sk.opsi_values) ? sk.opsi_values : null,
      parameters: bound.parameters,
      inferredEffects: inferred.effects,
      iconRef: sk.icon ?? null,
      provenance,
      warnings: bound.warnings,
    };

    skills.push(record);
  }

  // Backfill pass 1: raw EN skills not covered by MrLar.
  for (const [rawKey, rsk] of Object.entries(rawEn.skill)) {
    const canonicalId = String(rsk.id);
    if (seen.has(canonicalId)) continue;
    seen.add(canonicalId);
    consumedRawEn.add(rawKey);
    const sourceIds: SourceIdentifiers = { azurLaneTools: [canonicalId] };
    if (fernando && fernando.skill[canonicalId]) {
      sourceIds.fernando = canonicalId;
      consumedFernando.add(canonicalId);
    }
    const provenance: ProvenanceMap = {
      id: [prov("azur-lane-tools-data", RAWEN_SKILL_PATH, canonicalId, rawEn.commit)],
      name: [prov("azur-lane-tools-data", RAWEN_SKILL_PATH, canonicalId, rawEn.commit)],
      description: [prov("azur-lane-tools-data", RAWEN_SKILL_PATH, canonicalId, rawEn.commit)],
      type: [prov("azur-lane-tools-data", RAWEN_SKILL_PATH, canonicalId, rawEn.commit)],
      maxLevel: [prov("azur-lane-tools-data", RAWEN_SKILL_PATH, canonicalId, rawEn.commit)],
    };
    skills.push({
      id: canonicalId,
      sourceIds,
      name: rsk.name,
      description: rsk.desc,
      opsiDescription: null,
      type: resolveCatalog(SKILL_TYPES, rsk.type),
      maxLevel: rsk.max_level,
      values: [],
      opsiValues: null,
      // No structured values reach this pass, so there is nothing to bind. A
      // description that still references $N is surfaced as a warning.
      parameters: [],
      // With no parameters, no effect can bind a magnitude, so none is inferred.
      inferredEffects: [],
      iconRef: null,
      provenance,
      warnings: [
        "backfilled from raw EN — not present in MrLar",
        ...buildSkillParameters(rsk.desc, [], rsk.max_level).warnings,
      ],
    });
  }

  // Backfill pass 2: Fernando-only skills.
  if (fernando) {
    for (const [ferKey, fsk] of Object.entries(fernando.skill)) {
      const canonicalId = String(fsk.id);
      if (seen.has(canonicalId)) continue;
      seen.add(canonicalId);
      consumedFernando.add(canonicalId);
      const provenance: ProvenanceMap = {
        id: [prov("fernando-azur-lane", FERNANDO_SKILL_PATH, canonicalId, fernando.commit)],
        name: [prov("fernando-azur-lane", FERNANDO_SKILL_PATH, canonicalId, fernando.commit)],
        description: [prov("fernando-azur-lane", FERNANDO_SKILL_PATH, canonicalId, fernando.commit)],
        type: [prov("fernando-azur-lane", FERNANDO_SKILL_PATH, canonicalId, fernando.commit)],
        maxLevel: [prov("fernando-azur-lane", FERNANDO_SKILL_PATH, canonicalId, fernando.commit)],
      };
      skills.push({
        id: canonicalId,
        sourceIds: { fernando: canonicalId },
        name: fsk.name,
        description: fsk.desc ?? "",
        opsiDescription: null,
        type: resolveCatalog(SKILL_TYPES, fsk.type),
        maxLevel: fsk.max_level ?? 0,
        values: [],
        opsiValues: null,
        parameters: [],
        inferredEffects: [],
        iconRef: null,
        provenance,
        warnings: [
          "backfilled from Fernando — not present in MrLar or raw EN",
          ...buildSkillParameters(fsk.desc ?? "", [], fsk.max_level ?? 0).warnings,
        ],
      });
      void ferKey;
    }
  }

  // Any raw EN skill still not consumed = unmatched
  for (const rawKey of Object.keys(rawEn.skill)) {
    if (!consumedRawEn.has(rawKey) && !seen.has(String(rawEn.skill[rawKey]!.id))) {
      unmatched.push({
        entityType: "skill",
        source: "azur-lane-tools-data",
        sourceId: rawKey,
        name: rawEn.skill[rawKey]?.name ?? null,
        reason: "raw EN skill not incorporated (unexpected)",
      });
    }
  }
  void consumedFernando;

  skills.sort((a, b) => a.id.localeCompare(b.id));
  return { skills, conflicts, unmatched };
}

// ---------- augments ----------

export function normalizeAugments(
  sources: LoadedSources,
): { augments: Augment[]; conflicts: ConflictRecord[] } {
  const { mrlar } = sources;
  const conflicts: ConflictRecord[] = [];
  const seen = new Set<string>();
  const augments: Augment[] = [];

  for (const [mrlarKey, aug] of Object.entries(mrlar.augments)) {
    const canonicalId = String(aug.id);
    if (seen.has(canonicalId)) {
      conflicts.push({
        kind: "duplicate-canonical-id",
        entityType: "augment",
        canonicalId,
        message: `duplicate canonical augment id ${canonicalId} — MrLar key=${mrlarKey}`,
      });
      continue;
    }
    seen.add(canonicalId);

    const sourceIds: SourceIdentifiers = { mrlar: canonicalId };

    const provenance: ProvenanceMap = {};
    const add = (field: string, entry: FieldProvenance) => {
      const existing = provenance[field] ?? [];
      existing.push(entry);
      provenance[field] = existing;
    };
    add("id", prov("mrlar-azur-lane-data", MRLAR_AUGMENTS_PATH, canonicalId, mrlar.commit));
    add(
      "name",
      prov("mrlar-azur-lane-data", MRLAR_AUGMENTS_PATH, canonicalId, mrlar.commit),
    );
    add(
      "type",
      prov("mrlar-azur-lane-data", MRLAR_AUGMENTS_PATH, canonicalId, mrlar.commit),
    );
    add(
      "stats",
      prov("mrlar-azur-lane-data", MRLAR_AUGMENTS_PATH, canonicalId, mrlar.commit),
    );

    const stats = Array.isArray(aug.stats)
      ? aug.stats
          .filter((s) => isRecord(s))
          .map((s) => ({
            stat: typeof s.stat === "string" ? s.stat : "unknown",
            values: Array.isArray(s.values)
              ? s.values.filter((n): n is number => typeof n === "number")
              : [],
          }))
      : [];

    const record: Augment = {
      id: canonicalId,
      sourceIds,
      name: aug.name,
      aliases: asStringArray(aug.aliases).sort(),
      type: resolveCatalog(AUGMENT_TYPES, aug.type),
      rarity: resolveCatalog(RARITIES, aug.rarity),
      faction: resolveCatalog(NATIONS, aug.nation),
      maxLevel: aug.max,
      // MrLar `type` for augments already encodes hull compatibility; there
      // is no separate hull_restriction on augment records. Leave empty.
      hullRestriction: [],
      stats,
      skillUpgrades: Array.isArray(aug.skill_upgrades) ? aug.skill_upgrades : [],
      labels: flattenLabels(aug.labels),
      speciality: aug.speciality ?? "",
      craftable: aug.craftable === true,
      obtainable: aug.obtainable === true,
      important: aug.important === true,
      iconRef: aug.icon ?? null,
      provenance,
      warnings: [],
    };

    augments.push(record);
  }

  augments.sort((a, b) => a.id.localeCompare(b.id));
  return { augments, conflicts };
}

// ---------- reference validation ----------

export function validateReferences(
  ships: Ship[],
  equipment: Equipment[],
  skills: Skill[],
  augments: Augment[],
): InvalidReference[] {
  const skillIds = new Set(skills.map((s) => s.id));
  const equipmentIds = new Set(equipment.map((e) => e.id));
  const augmentIds = new Set(augments.map((a) => a.id));
  const problems: InvalidReference[] = [];

  for (const ship of ships) {
    for (const sid of ship.skillIds) {
      const t = String(sid);
      if (!skillIds.has(t)) {
        problems.push({
          entityType: "ship",
          canonicalId: ship.id,
          fromField: "skillIds",
          targetType: "skill",
          targetId: t,
          message: `ship ${ship.id} references unknown skill ${t}`,
        });
      }
    }
    // A retrofit skill change names both the skill GAINED and the skill LOST, and
    // both must resolve — a replacement pointing at a skill we do not have would
    // make the retrofitted skill list underivable. Reported, never dropped.
    for (const change of ship.retrofit.effects?.skillChanges ?? []) {
      for (const [field, id] of [
        ["retrofit.skillChanges.skillId", change.skillId],
        ["retrofit.skillChanges.replacesSkillId", change.replacesSkillId],
      ] as const) {
        if (id === null) continue;
        const t = String(id);
        if (!skillIds.has(t)) {
          problems.push({
            entityType: "ship",
            canonicalId: ship.id,
            fromField: field,
            targetType: "skill",
            targetId: t,
            message: `ship ${ship.id} retrofit references unknown skill ${t}`,
          });
        }
      }
    }
    // Note: slot defaultEquipmentId is not validated against the canonical
    // equipment set. Default equipment IDs (typically 100-499) come from a
    // separate raw-EN "generic default" ID space (equip_data_template.json
    // entries) that is not merged into the player-facing canonical
    // equipment set. These are game-internal placeholders, not owned items.
    if (ship.uniqueAugmentId !== null) {
      const t = String(ship.uniqueAugmentId);
      if (!augmentIds.has(t)) {
        problems.push({
          entityType: "ship",
          canonicalId: ship.id,
          fromField: "uniqueAugmentId",
          targetType: "augment",
          targetId: t,
          message: `ship ${ship.id} unique augment ${t} not in augment set`,
        });
      }
    }
  }

  for (const eq of equipment) {
    for (const sid of eq.skillIds) {
      const t = String(sid);
      if (!skillIds.has(t)) {
        problems.push({
          entityType: "equipment",
          canonicalId: eq.id,
          fromField: "skillIds",
          targetType: "skill",
          targetId: t,
          message: `equipment ${eq.id} references unknown skill ${t}`,
        });
      }
    }
  }

  for (const aug of augments) {
    for (const upg of aug.skillUpgrades) {
      if (upg.replace !== null) {
        const t = String(upg.replace);
        if (!skillIds.has(t)) {
          problems.push({
            entityType: "augment",
            canonicalId: aug.id,
            fromField: "skillUpgrades[].replace",
            targetType: "skill",
            targetId: t,
            message: `augment ${aug.id} skillUpgrade.replace ${t} not in skill set`,
          });
        }
      }
      const w = String(upg.with);
      if (!skillIds.has(w)) {
        problems.push({
          entityType: "augment",
          canonicalId: aug.id,
          fromField: "skillUpgrades[].with",
          targetType: "skill",
          targetId: w,
          message: `augment ${aug.id} skillUpgrade.with ${w} not in skill set`,
        });
      }
    }
  }

  return problems;
}

