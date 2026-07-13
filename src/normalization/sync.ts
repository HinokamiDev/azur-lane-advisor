import { statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { loadSources } from "./loaders.ts";
import {
  normalizeAugments,
  normalizeEquipment,
  normalizeHullTypes,
  normalizeShips,
  normalizeSkills,
  validateReferences,
} from "./normalize.ts";
import {
  ensureCleanDir,
  sha256,
  stringifyDeterministic,
  writeAtomic,
} from "./writer.ts";
import { buildSkillEffectLedger } from "./skill-effect-ledger.ts";
import type { Ship, Equipment, Skill, Augment } from "./schemas.ts";
import { GeneratedManifest } from "./schemas.ts";

export const MASTER_DIR_REL = "data/generated/master";

export interface SyncOptions {
  readonly projectRoot: string;
  readonly logger?: (line: string) => void;
}

export interface SyncSummary {
  readonly ships: number;
  readonly equipment: number;
  readonly skills: number;
  readonly augments: number;
  readonly conflicts: number;
  readonly unmatched: number;
  readonly invalidReferences: number;
  readonly filesWritten: readonly string[];
}

export async function sync(options: SyncOptions): Promise<SyncSummary> {
  const log = options.logger ?? ((l) => process.stdout.write(l + "\n"));
  const root = options.projectRoot;

  log("loading upstream sources");
  const sources = loadSources(root);

  log("normalizing hull types");
  const hulls = normalizeHullTypes(sources);
  log(`  hull types: ${hulls.length} (${hulls.filter((h) => h.formationSide === "unsupported").length} with no fleet side)`);

  log("normalizing ships");
  const shipRes = normalizeShips(sources);
  log(`  ships: ${shipRes.ships.length} canonical, ${shipRes.unmatched.length} unmatched`);

  log("normalizing equipment");
  const equipRes = normalizeEquipment(sources);
  log(`  equipment: ${equipRes.equipment.length} canonical, ${equipRes.unmatched.length} unmatched`);

  log("normalizing skills");
  const skillRes = normalizeSkills(sources);
  log(`  skills: ${skillRes.skills.length} canonical, ${skillRes.unmatched.length} unmatched`);

  log("normalizing augments");
  const augRes = normalizeAugments(sources);
  log(`  augments: ${augRes.augments.length} canonical`);

  log("validating cross-entity references");
  const invalidRefs = validateReferences(
    shipRes.ships,
    equipRes.equipment,
    skillRes.skills,
    augRes.augments,
  );
  log(`  invalid references: ${invalidRefs.length}`);

  const conflicts = [
    ...shipRes.conflicts,
    ...equipRes.conflicts,
    ...skillRes.conflicts,
    ...augRes.conflicts,
  ];
  const unmatched = [
    ...shipRes.unmatched,
    ...equipRes.unmatched,
    ...skillRes.unmatched,
  ];

  const masterDir = resolve(root, MASTER_DIR_REL);
  ensureCleanDir(masterDir);
  ensureCleanDir(resolve(masterDir, "indexes"));
  ensureCleanDir(resolve(masterDir, "reports"));

  const files: { relPath: string; absPath: string; contents: string }[] = [];

  const push = (rel: string, data: unknown) => {
    const abs = resolve(masterDir, rel);
    const contents = stringifyDeterministic(data);
    writeAtomic(abs, contents);
    files.push({ relPath: rel, absPath: abs, contents });
  };

  push("ships.json", shipRes.ships);
  push("equipment.json", equipRes.equipment);
  push("skills.json", skillRes.skills);
  push("augments.json", augRes.augments);
  // The hull catalog. Its reason for existing is `formationSide`: a retrofit can
  // CHANGE a ship's hull, and re-deriving the side then needs a hull-keyed
  // lookup that the ship corpus cannot provide (no ship has `ddgv` as a base
  // hull). Source-backed, so nothing has to infer a side from a hull code.
  push("hulls.json", hulls);

  // Indexes
  push("indexes/ship-by-name.json", buildNameIndex(shipRes.ships));
  push("indexes/ship-by-alias.json", buildAliasIndex(shipRes.ships));
  push("indexes/ship-by-source-id.json", buildSourceIdIndex(shipRes.ships));
  push("indexes/equipment-by-name.json", buildNameIndex(equipRes.equipment));
  push("indexes/equipment-by-source-id.json", buildSourceIdIndex(equipRes.equipment));

  // Reports
  push("reports/conflicts.json", conflicts);
  push("reports/unmatched-records.json", unmatched);
  push("reports/invalid-references.json", invalidRefs);
  push("reports/coverage.json", buildCoverage(shipRes.ships, equipRes.equipment, skillRes.skills, augRes.augments));
  push("reports/id-mapping.json", buildIdMapping(shipRes.ships, equipRes.equipment, skillRes.skills, augRes.augments));
  // The extraction coverage ledger: every stat-buff candidate clause in the
  // corpus, accepted or not. A rejection must never be indistinguishable from
  // an absence, so the rejections are generated data too — not a side note.
  push(
    "reports/skill-effect-coverage.json",
    buildSkillEffectLedger(shipRes.ships, skillRes.skills),
  );

  // Manifest — hashed after every other file has been written, and hashes
  // are computed from the exact bytes we just wrote (not re-read from disk).
  const manifest = GeneratedManifest.parse({
    schemaVersion: 1,
    sourceCommits: {
      lycorisPackageVersion: sources.lycoris.packageVersion,
      lycorisSourceCommit: findCommit(sources, "lycoris-source"),
      mrlarCommit: sources.mrlar.commit,
      azurLaneToolsCommit: sources.rawEn.commit,
      fernandoCommit: sources.fernando?.commit ?? null,
    },
    counts: {
      ships: shipRes.ships.length,
      equipment: equipRes.equipment.length,
      skills: skillRes.skills.length,
      augments: augRes.augments.length,
      conflicts: conflicts.length,
      unmatched: unmatched.length,
      invalidReferences: invalidRefs.length,
    },
    files: files
      .map((f) => ({
        path: f.relPath,
        sha256: sha256(f.contents),
        sizeBytes: statSync(f.absPath).size,
      }))
      .sort((a, b) => a.path.localeCompare(b.path)),
  });
  const manifestAbs = resolve(masterDir, "manifest.json");
  writeAtomic(manifestAbs, stringifyDeterministic(manifest));

  log("wrote generated master data");
  log(`  location: ${relative(root, masterDir)}`);
  log(`  files: ${files.length + 1}`);
  log(
    `  counts: ships=${shipRes.ships.length} equipment=${equipRes.equipment.length} skills=${skillRes.skills.length} augments=${augRes.augments.length}`,
  );
  log(
    `  conflicts=${conflicts.length} unmatched=${unmatched.length} invalidReferences=${invalidRefs.length}`,
  );

  return {
    ships: shipRes.ships.length,
    equipment: equipRes.equipment.length,
    skills: skillRes.skills.length,
    augments: augRes.augments.length,
    conflicts: conflicts.length,
    unmatched: unmatched.length,
    invalidReferences: invalidRefs.length,
    filesWritten: [...files.map((f) => f.relPath), "manifest.json"],
  };
}

function findCommit(sources: ReturnType<typeof loadSources>, name: string): string | null {
  const entry = sources.manifest.sources.find((s) => s.name === name);
  return entry?.resolvedCommit ?? null;
}

function buildNameIndex(records: Array<Ship | Equipment>): Record<string, string[]> {
  const idx: Record<string, string[]> = {};
  for (const r of records) {
    const name = (r as { names?: { en?: string } }).names?.en;
    if (!name) continue;
    const key = normalizeName(name);
    const bucket = idx[key] ?? [];
    bucket.push(r.id);
    idx[key] = bucket;
  }
  for (const k of Object.keys(idx)) idx[k]!.sort();
  return idx;
}

function buildAliasIndex(ships: Ship[]): Record<string, string[]> {
  const idx: Record<string, string[]> = {};
  for (const ship of ships) {
    for (const a of ship.aliases) {
      const key = normalizeName(a);
      const bucket = idx[key] ?? [];
      bucket.push(ship.id);
      idx[key] = bucket;
    }
  }
  for (const k of Object.keys(idx)) idx[k]!.sort();
  return idx;
}

function buildSourceIdIndex(records: Array<Ship | Equipment>): Record<string, Record<string, string>> {
  const idx: Record<string, Record<string, string>> = {
    mrlar: {},
    fernando: {},
    lycoris: {},
    "azur-lane-tools": {},
  };
  for (const r of records) {
    const sid = r.sourceIds;
    if (sid.mrlar) idx.mrlar![sid.mrlar] = r.id;
    if (sid.fernando) idx.fernando![sid.fernando] = r.id;
    if (sid.lycoris) idx.lycoris![sid.lycoris] = r.id;
    if (sid.azurLaneTools) {
      for (const alt of sid.azurLaneTools) idx["azur-lane-tools"]![alt] = r.id;
    }
  }
  return idx;
}

function buildCoverage(
  ships: Ship[],
  equipment: Equipment[],
  skills: Skill[],
  augments: Augment[],
): unknown {
  const shipCls = ships.reduce(
    (acc, s) => {
      if (s.classification.isBase) acc.base += 1;
      if (s.classification.isBulin) acc.bulin += 1;
      if (s.classification.isResearch) acc.research += 1;
      if (s.classification.isFate) acc.fate += 1;
      if (s.classification.isMeta) acc.meta += 1;
      if (s.classification.isCollab) acc.collab += 1;
      if (s.classification.isMuSeries) acc.muSeries += 1;
      if (s.classification.hasRetrofit) acc.withRetrofit += 1;
      return acc;
    },
    { base: 0, bulin: 0, research: 0, fate: 0, meta: 0, collab: 0, muSeries: 0, withRetrofit: 0 },
  );

  const matchCount = <
    T extends {
      sourceIds: {
        mrlar?: string | undefined;
        azurLaneTools?: readonly string[] | undefined;
        fernando?: string | undefined;
        lycoris?: string | undefined;
      };
    },
  >(
    arr: readonly T[],
  ) => ({
    canonical: arr.length,
    matchedMrlar: arr.filter((r) => r.sourceIds.mrlar).length,
    matchedAzurLaneTools: arr.filter((r) => (r.sourceIds.azurLaneTools ?? []).length > 0).length,
    matchedFernando: arr.filter((r) => r.sourceIds.fernando).length,
    matchedLycoris: arr.filter((r) => r.sourceIds.lycoris).length,
  });

  const augMatch = matchCount(augments);
  return {
    ships: { ...matchCount(ships), classifications: shipCls },
    equipment: matchCount(equipment),
    skills: matchCount(skills),
    augments: {
      canonical: augments.length,
      matchedMrlar: augMatch.matchedMrlar,
    },
  };
}

function buildIdMapping(
  ships: Ship[],
  equipment: Equipment[],
  skills: Skill[],
  augments: Augment[],
): unknown {
  const forEntity = <T extends { id: string; sourceIds: object }>(
    arr: T[],
    entityType: string,
  ) =>
    arr
      .map((r) => ({ canonicalId: r.id, entityType, sourceIds: r.sourceIds }))
      .sort((a, b) => a.canonicalId.localeCompare(b.canonicalId));
  return {
    ships: forEntity(ships, "ship"),
    equipment: forEntity(equipment, "equipment"),
    skills: forEntity(skills, "skill"),
    augments: forEntity(augments, "augment"),
  };
}

export function normalizeName(name: string): string {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}
