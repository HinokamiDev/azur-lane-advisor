import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { z } from "zod";
import { AzurData } from "@lycoristech/azurapi";
import { LYCORIS_PACKAGE_NAME } from "./config.ts";
import { UpstreamSourcesManifest, type SourceManifestEntry } from "./manifest.ts";

export const AUDIT_JSON_REL = "data/manifests/data-audit.json";
export const AUDIT_MD_REL = "docs/data-source-audit.md";
export const LYCORIS_SAMPLES_REL = "data/samples/upstream/lycoris";

export const AuditReport = z.object({
  version: z.literal(1),
  generatedAt: z.string().datetime(),
  sources: z.record(z.string(), z.unknown()),
  lycorisProbes: z.record(z.string(), z.unknown()),
  crossSource: z.object({
    identifiers: z.record(z.string(), z.array(z.string())),
    entityAvailability: z.record(z.string(), z.array(z.string())),
    questions: z.record(z.string(), z.string()),
  }),
});
export type AuditReport = z.infer<typeof AuditReport>;

export interface AuditOptions {
  readonly projectRoot: string;
  readonly logger?: (line: string) => void;
  readonly nowIso?: string;
}

export async function audit(options: AuditOptions): Promise<AuditReport> {
  const log = options.logger ?? ((line) => process.stdout.write(line + "\n"));
  const now = options.nowIso ?? new Date().toISOString();
  const root = options.projectRoot;

  const manifest = readManifest(root);
  const bySource = new Map(manifest.sources.map((s) => [s.name, s]));

  const sourceAudits: Record<string, unknown> = {};

  const lycorisPkg = bySource.get("lycoris-package");
  if (lycorisPkg && lycorisPkg.status !== "skipped" && lycorisPkg.status !== "failed") {
    log("auditing lycoris-package");
    sourceAudits["lycoris-package"] = auditLycorisPackage(root);
  } else {
    sourceAudits["lycoris-package"] = { status: "skipped" };
  }

  const lycorisSrc = bySource.get("lycoris-source");
  if (lycorisSrc && lycorisSrc.localPath && lycorisSrc.status !== "skipped") {
    log("auditing lycoris-source");
    sourceAudits["lycoris-source"] = auditLycorisSource(root, lycorisSrc);
  } else {
    sourceAudits["lycoris-source"] = { status: "skipped" };
  }

  const mrlar = bySource.get("mrlar-azur-lane-data");
  if (mrlar && mrlar.localPath && mrlar.status !== "skipped") {
    log("auditing mrlar-azur-lane-data");
    sourceAudits["mrlar-azur-lane-data"] = auditMrLar(root, mrlar);
  } else {
    sourceAudits["mrlar-azur-lane-data"] = { status: "skipped" };
  }

  const alt = bySource.get("azur-lane-tools-data");
  if (alt && alt.localPath && alt.status !== "skipped") {
    log("auditing azur-lane-tools-data");
    sourceAudits["azur-lane-tools-data"] = auditAzurLaneTools(root, alt);
  } else {
    sourceAudits["azur-lane-tools-data"] = { status: "skipped" };
  }

  const fernando = bySource.get("fernando-azur-lane");
  if (fernando && fernando.localPath && fernando.status !== "skipped" && fernando.status !== "failed") {
    log("auditing fernando-azur-lane");
    sourceAudits["fernando-azur-lane"] = auditFernando(root, fernando);
  } else {
    sourceAudits["fernando-azur-lane"] = {
      status: "skipped",
      reason: fernando?.notes ?? "not present",
    };
  }

  log("running lycoris functional probes");
  const lycorisProbes = probeLycoris(root, log);

  const crossSource = buildCrossSource(sourceAudits);

  const report = AuditReport.parse({
    version: 1,
    generatedAt: now,
    sources: sourceAudits,
    lycorisProbes,
    crossSource,
  });

  const auditJsonPath = resolve(root, AUDIT_JSON_REL);
  mkdirSync(dirname(auditJsonPath), { recursive: true });
  writeFileSync(auditJsonPath, JSON.stringify(report, null, 2) + "\n");
  log(`wrote ${AUDIT_JSON_REL}`);

  const mdPath = resolve(root, AUDIT_MD_REL);
  writeFileSync(mdPath, renderMarkdown(report, manifest));
  log(`wrote ${AUDIT_MD_REL}`);

  return report;
}

function readManifest(root: string): UpstreamSourcesManifest {
  const p = resolve(root, "data/manifests/upstream-sources.json");
  if (!existsSync(p)) {
    throw new Error(
      `manifest not found at ${p}. Run \`npm run data:bootstrap\` first.`,
    );
  }
  return UpstreamSourcesManifest.parse(JSON.parse(readFileSync(p, "utf8")));
}

// ---------- Lycoris (installed package) ----------

interface LycorisPackageAudit {
  readonly status: "audited";
  readonly packageName: string;
  readonly packageVersion: string;
  readonly bundledDataVersion: unknown;
  readonly bundledFiles: readonly { path: string; sizeBytes: number }[];
  readonly exportedApi: readonly string[];
  readonly shipCount: number;
  readonly shipListEntryShape: readonly string[];
  readonly shipRecordShape: readonly string[];
  readonly hullTypesObserved: readonly string[];
  readonly raritiesObserved: readonly string[];
  readonly entityCoverage: EntityCoverage;
}

function auditLycorisPackage(root: string): LycorisPackageAudit {
  const pkgDir = resolve(root, "node_modules", LYCORIS_PACKAGE_NAME);
  const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as {
    name: string;
    version: string;
  };
  const dataDir = join(pkgDir, "data");
  const bundledFiles = readdirSync(dataDir).map((f) => ({
    path: `data/${f}`,
    sizeBytes: statSync(join(dataDir, f)).size,
  }));
  const versionJson = JSON.parse(readFileSync(join(dataDir, "version.json"), "utf8"));
  const shipList = JSON.parse(readFileSync(join(dataDir, "ship-list.json"), "utf8")) as unknown[];
  const ships = JSON.parse(readFileSync(join(dataDir, "ships.json"), "utf8")) as Record<string, Record<string, unknown>>;
  const firstShipId = Object.keys(ships)[0];
  if (firstShipId === undefined) {
    throw new Error("Lycoris ships.json has no entries");
  }
  const firstShip = ships[firstShipId] as Record<string, unknown>;
  const hullTypes = uniqValuesFromArray(shipList as Record<string, unknown>[], "hullType", 40);
  const rarities = uniqValuesFromArray(shipList as Record<string, unknown>[], "rarity", 40);

  const idDts = readFileSync(join(pkgDir, "dist/index.d.ts"), "utf8");
  const exportedApi = Array.from(
    idDts.matchAll(/export (?:type |class |function |interface )?\{?\s*([A-Za-z0-9_]+)/g),
    (m) => m[1] as string,
  );

  return {
    status: "audited",
    packageName: pkg.name,
    packageVersion: pkg.version,
    bundledDataVersion: versionJson,
    bundledFiles,
    exportedApi: Array.from(new Set(exportedApi)),
    shipCount: Object.keys(ships).length,
    shipListEntryShape:
      shipList.length > 0 && typeof shipList[0] === "object" && shipList[0] !== null
        ? Object.keys(shipList[0] as Record<string, unknown>)
        : [],
    shipRecordShape: Object.keys(firstShip),
    hullTypesObserved: hullTypes,
    raritiesObserved: rarities,
    entityCoverage: {
      ships: "full",
      shipList: "full",
      equipment: "none",
      skills: "none",
      augments: "none",
      skins: "not-standalone",
      factions: "not-standalone",
      hullTypes: "not-standalone",
      rarities: "not-standalone",
      retrofit: "not-standalone",
      fleetTech: "none",
      meowfficers: "none",
      research: "none",
      icons: "referenced-by-url",
      aliases: "none",
    },
  };
}

// ---------- Lycoris source repo ----------

interface LycorisSourceAudit {
  readonly status: "audited";
  readonly topPaths: readonly string[];
  readonly srcFiles: readonly string[];
  readonly dataFiles: readonly string[];
  readonly docsPaths: readonly string[];
  readonly hasSchema: boolean;
  readonly resolvedCommit: string | null;
}

function auditLycorisSource(
  root: string,
  entry: SourceManifestEntry,
): LycorisSourceAudit {
  const abs = resolve(root, entry.localPath as string);
  const topPaths = readdirSync(abs).filter((p) => !p.startsWith("."));
  const srcDir = join(abs, "src");
  const dataDir = join(abs, "data");
  const docsDir = join(abs, "docs");
  const srcFiles = existsSync(srcDir) ? listFiles(srcDir, abs, 200) : [];
  const dataFiles = existsSync(dataDir) ? listFiles(dataDir, abs, 50) : [];
  const docsPaths = existsSync(docsDir) ? listFiles(docsDir, abs, 30) : [];
  return {
    status: "audited",
    topPaths,
    srcFiles,
    dataFiles,
    docsPaths,
    hasSchema: srcFiles.some((f) => f.includes("schema")),
    resolvedCommit: entry.resolvedCommit,
  };
}

// ---------- MrLar ----------

interface DatasetSummary {
  readonly path: string;
  readonly bytes: number;
  readonly containerType: "dict" | "list" | "other";
  readonly count: number;
  readonly firstKey: string | number | null;
  readonly recordShape: readonly string[] | null;
}

interface MrLarAudit {
  readonly status: "audited";
  readonly topPaths: readonly string[];
  readonly datasets: readonly DatasetSummary[];
  readonly typeDeclarations: readonly string[];
  readonly aliases: {
    readonly shipAliasCount: number;
    readonly equipAliasCount: number;
    readonly sampleShipAlias: unknown;
  };
  readonly readmeExcerpt: string;
  readonly entityCoverage: EntityCoverage;
  readonly resolvedCommit: string | null;
}

function auditMrLar(root: string, entry: SourceManifestEntry): MrLarAudit {
  const abs = resolve(root, entry.localPath as string);
  const topPaths = readdirSync(abs).filter((p) => !p.startsWith("."));
  const dataDir = join(abs, "data");
  const summaries: DatasetSummary[] = [];
  for (const f of readdirSync(dataDir)) {
    const full = join(dataDir, f);
    const st = statSync(full);
    if (st.isFile() && f.endsWith(".json")) {
      summaries.push(summarizeJson(f, full));
    }
  }
  summaries.sort((a, b) => a.path.localeCompare(b.path));

  const typesDir = join(abs, "types");
  const typeDeclarations = existsSync(typesDir) ? readdirSync(typesDir).sort() : [];

  const shipAliases = JSON.parse(readFileSync(join(abs, "meta/ship_aliases.json"), "utf8")) as Record<string, unknown>;
  const equipAliases = JSON.parse(readFileSync(join(abs, "meta/equip_aliases.json"), "utf8")) as Record<string, unknown>;
  const firstAliasKey = Object.keys(shipAliases)[0];
  return {
    status: "audited",
    topPaths,
    datasets: summaries,
    typeDeclarations,
    aliases: {
      shipAliasCount: Object.keys(shipAliases).length,
      equipAliasCount: Object.keys(equipAliases).length,
      sampleShipAlias:
        firstAliasKey !== undefined
          ? { id: firstAliasKey, ...(shipAliases[firstAliasKey] as object) }
          : null,
    },
    readmeExcerpt: readFileSync(join(abs, "README.md"), "utf8").slice(0, 400),
    entityCoverage: {
      ships: "full",
      shipList: "full",
      equipment: "full",
      skills: "full",
      augments: "full",
      skins: "full",
      factions: "via-nation-field",
      hullTypes: "via-hull-field",
      rarities: "via-rarity-field",
      retrofit: "cost-only",
      fleetTech: "full",
      meowfficers: "full",
      research: "full",
      icons: "referenced-by-url",
      aliases: "full",
    },
    resolvedCommit: entry.resolvedCommit,
  };
}

// ---------- AzurLaneTools ----------

interface AzurLaneToolsAudit {
  readonly status: "audited";
  readonly topPaths: readonly string[];
  readonly serverCoverage: Record<string, "fetched" | "not-fetched">;
  readonly en: {
    readonly rootFiles: readonly string[];
    readonly shareCfg: {
      readonly totalFiles: number;
      readonly totalBytes: number;
      readonly categorized: Record<string, readonly string[]>;
    };
    readonly notFetched: readonly string[];
  };
  readonly versions: readonly { server: string; content: string }[];
  readonly entityCoverage: EntityCoverage;
  readonly resolvedCommit: string | null;
}

function auditAzurLaneTools(
  root: string,
  entry: SourceManifestEntry,
): AzurLaneToolsAudit {
  const abs = resolve(root, entry.localPath as string);
  const topPaths = readdirSync(abs).filter((p) => !p.startsWith("."));

  const enDir = join(abs, "EN");
  const enRootFiles = existsSync(enDir)
    ? readdirSync(enDir).filter((f) => statSync(join(enDir, f)).isFile())
    : [];

  const shareCfgDir = join(enDir, "ShareCfg");
  const shareCfgFiles = existsSync(shareCfgDir) ? readdirSync(shareCfgDir).sort() : [];
  let totalBytes = 0;
  for (const f of shareCfgFiles) totalBytes += statSync(join(shareCfgDir, f)).size;

  const categorized: Record<string, string[]> = {
    ship_data: [],
    ship_meta: [],
    ship_skin: [],
    ship_l2d: [],
    ship_other: [],
    equip_data: [],
    equip_upgrade: [],
    equip_skin: [],
    equip_bullet_or_type: [],
    skill: [],
    weapon: [],
    fleet_tech: [],
    world: [],
    activity: [],
    item: [],
    island_and_dorm: [],
    other: [],
  };
  for (const f of shareCfgFiles) {
    if (f.startsWith("ship_data_")) categorized.ship_data!.push(f);
    else if (f.startsWith("ship_meta_")) categorized.ship_meta!.push(f);
    else if (f.startsWith("ship_skin_")) categorized.ship_skin!.push(f);
    else if (f.startsWith("ship_l2d")) categorized.ship_l2d!.push(f);
    else if (f.startsWith("ship_")) categorized.ship_other!.push(f);
    else if (f.startsWith("equip_data_")) categorized.equip_data!.push(f);
    else if (f.startsWith("equip_upgrade_")) categorized.equip_upgrade!.push(f);
    else if (f.startsWith("equip_skin_")) categorized.equip_skin!.push(f);
    else if (f.startsWith("equip_bullet") || f === "equip_data_by_type.json") categorized.equip_bullet_or_type!.push(f);
    else if (f.startsWith("skill_") || f === "skillCfg.json") categorized.skill!.push(f);
    else if (f.startsWith("weapon_")) categorized.weapon!.push(f);
    else if (f.startsWith("fleet_tech")) categorized.fleet_tech!.push(f);
    else if (f.startsWith("world_")) categorized.world!.push(f);
    else if (f.startsWith("activity_")) categorized.activity!.push(f);
    else if (f.startsWith("item_")) categorized.item!.push(f);
    else if (f.startsWith("island_") || f.startsWith("dorm3d_")) categorized.island_and_dorm!.push(f);
    else categorized.other!.push(f);
  }

  const versionsDir = join(abs, "versions");
  const versions: { server: string; content: string }[] = [];
  if (existsSync(versionsDir)) {
    for (const f of readdirSync(versionsDir).filter((n) => n.endsWith(".txt")).sort()) {
      versions.push({
        server: f.replace(/\.txt$/, ""),
        content: readFileSync(join(versionsDir, f), "utf8").trim(),
      });
    }
  }

  return {
    status: "audited",
    topPaths,
    serverCoverage: {
      CN: "not-fetched",
      EN: "fetched",
      JP: "not-fetched",
      KR: "not-fetched",
      TW: "not-fetched",
    },
    en: {
      rootFiles: enRootFiles,
      shareCfg: {
        totalFiles: shareCfgFiles.length,
        totalBytes,
        categorized: Object.fromEntries(
          Object.entries(categorized).map(([k, v]) => [k, v.slice(0, 20) as readonly string[]]),
        ),
      },
      notFetched: ["EN/GameCfg/", "EN/sharecfgdata/"],
    },
    versions,
    entityCoverage: {
      ships: "raw-template",
      shipList: "derivable-from-template",
      equipment: "raw-template",
      skills: "raw-template",
      augments: "unknown-not-inspected",
      skins: "raw-template",
      factions: "unknown-not-inspected",
      hullTypes: "unknown-not-inspected",
      rarities: "unknown-not-inspected",
      retrofit: "via-ship_meta_breakout",
      fleetTech: "raw-template",
      meowfficers: "unknown-not-inspected",
      research: "unknown-not-inspected",
      icons: "not-standalone",
      aliases: "none",
    },
    resolvedCommit: entry.resolvedCommit,
  };
}

// ---------- Fernando ----------

interface FernandoAudit {
  readonly status: "audited";
  readonly topPaths: readonly string[];
  readonly datasets: readonly DatasetSummary[];
  readonly docPaths: readonly string[];
  readonly versionSample: unknown;
  readonly entityCoverage: EntityCoverage;
  readonly resolvedCommit: string | null;
  readonly branch: string | null;
}

function auditFernando(root: string, entry: SourceManifestEntry): FernandoAudit {
  const abs = resolve(root, entry.localPath as string);
  const topPaths = readdirSync(abs).filter((p) => !p.startsWith("."));
  const datasets: DatasetSummary[] = [];
  for (const f of readdirSync(abs)) {
    if (!f.endsWith(".json")) continue;
    const full = join(abs, f);
    if (!statSync(full).isFile()) continue;
    datasets.push(summarizeJson(f, full));
  }
  datasets.sort((a, b) => a.path.localeCompare(b.path));
  const docsDir = join(abs, "docs");
  const docPaths = existsSync(docsDir) ? readdirSync(docsDir).sort() : [];
  const versionJsonPath = join(abs, "version.json");
  const versionSample = existsSync(versionJsonPath)
    ? JSON.parse(readFileSync(versionJsonPath, "utf8"))
    : null;
  return {
    status: "audited",
    topPaths,
    datasets,
    docPaths,
    versionSample,
    entityCoverage: {
      ships: "full",
      shipList: "derivable",
      equipment: "full",
      skills: "full",
      augments: "none",
      skins: "full",
      factions: "full",
      hullTypes: "full",
      rarities: "via-ship-field",
      retrofit: "via-breakout-field",
      fleetTech: "via-hulltype-tech",
      meowfficers: "full",
      research: "none",
      icons: "referenced-by-url-not-images",
      aliases: "none",
    },
    resolvedCommit: entry.resolvedCommit,
    branch: entry.branch,
  };
}

// ---------- Lycoris probes ----------

interface LycorisProbes {
  readonly usedShipsCount: number;
  readonly usedCiIdMapSize: number;
  readonly byExactName: Record<string, unknown>;
  readonly byId: Record<string, unknown>;
  readonly fuzzySearch: Record<string, unknown>;
  readonly metaShowdownCoverage: Record<string, unknown>;
  readonly getAllSample: unknown;
  readonly savedSamples: readonly string[];
}

function probeLycoris(root: string, log: (line: string) => void): LycorisProbes {
  const bundledDataPath = resolve(root, "node_modules", LYCORIS_PACKAGE_NAME, "data");
  const azur = new AzurData({ dataPath: bundledDataPath });
  const usedShipsCount = azur.ships.count();
  const all = azur.ships.getAll();
  const getAllSample = all.slice(0, 3);

  const byExactName: Record<string, unknown> = {};
  const savedSamples: string[] = [];

  // Candidates chosen after inspecting Lycoris fuzzy-search results:
  //  - Belfast (base KAN-SEN, well-known)
  //  - Hood (retrofit example)
  //  - Akagi μ (Lycoris carries the μ-series; the separate "META Showdown"
  //    ships e.g. "Alsace META" are NOT present, and we record that fact.)
  //  - Neptune (Priority Research ship)
  //  - Kizuna AI (collaboration ship)
  const candidates: { label: string; query: string }[] = [
    { label: "belfast", query: "Belfast" },
    { label: "retrofit_candidate_hood", query: "Hood" },
    { label: "mu_series_candidate_akagi_mu", query: "Akagi μ" },
    { label: "research_candidate_neptune", query: "Neptune" },
    { label: "collab_candidate_kizuna_ai", query: "Kizuna AI" },
  ];

  const samplesDir = resolve(root, LYCORIS_SAMPLES_REL);
  if (existsSync(samplesDir)) rmSync(samplesDir, { recursive: true });
  mkdirSync(samplesDir, { recursive: true });
  const versionJson = JSON.parse(
    readFileSync(resolve(root, "node_modules", LYCORIS_PACKAGE_NAME, "data/version.json"), "utf8"),
  );

  const sidecarMeta = {
    packageName: LYCORIS_PACKAGE_NAME,
    packageVersion: JSON.parse(
      readFileSync(resolve(root, "node_modules", LYCORIS_PACKAGE_NAME, "package.json"), "utf8"),
    ).version,
    bundledDataVersion: versionJson,
    note:
      "These sample records are unmodified copies of the data returned by the installed @lycoristech/azurapi package. Sources of truth: node_modules/@lycoristech/azurapi/data.",
  };
  writeFileSync(join(samplesDir, "_meta.json"), JSON.stringify(sidecarMeta, null, 2) + "\n");
  savedSamples.push(relative(root, join(samplesDir, "_meta.json")));

  for (const c of candidates) {
    const ship = azur.ships.get(c.query);
    byExactName[c.query] = ship
      ? { found: true, id: (ship as { id?: string }).id, name: readShipName(ship) }
      : { found: false };
    if (ship) {
      const path = join(samplesDir, `${c.label}.json`);
      writeFileSync(path, JSON.stringify(ship, null, 2) + "\n");
      savedSamples.push(relative(root, path));
    }
  }

  const belfastByExact = azur.ships.get("Belfast");
  const belfastId = belfastByExact
    ? (belfastByExact as { id?: string }).id
    : undefined;
  const byId: Record<string, unknown> = {};
  if (belfastId) {
    const shipById = azur.ships.getById(belfastId);
    byId[belfastId] = shipById
      ? { found: true, name: readShipName(shipById) }
      : { found: false };
  }

  const fuzzySearch: Record<string, unknown> = {};
  for (const q of ["Belfast", "belfat", "warspite", "unicorn", "μ"]) {
    const hits = azur.ships.search(q, 5);
    fuzzySearch[q] = hits.map((s) => ({
      id: (s as { id?: string }).id,
      name: readShipName(s),
    }));
  }

  // Explicit META Showdown coverage check — the game's META series ships
  // (e.g. "Alsace META", "Bismarck Zwei", "Yamashiro Kai") are distinct
  // from the μ-series. Recording whether Lycoris ships this data.
  const metaShowdownCoverage: Record<string, unknown> = {};
  for (const q of ["Alsace META", "Bismarck Zwei", "META"]) {
    const exact = azur.ships.get(q);
    const fuzzy = azur.ships.search(q, 3);
    metaShowdownCoverage[q] = {
      exactMatch: exact ? { id: (exact as { id?: string }).id } : null,
      fuzzyTopHit:
        fuzzy.length > 0
          ? { id: (fuzzy[0] as { id?: string }).id, name: readShipName(fuzzy[0]) }
          : null,
    };
  }

  log(`  lycoris: ${savedSamples.length - 1} sample records saved`);

  return {
    usedShipsCount,
    usedCiIdMapSize: usedShipsCount,
    byExactName,
    byId,
    fuzzySearch,
    metaShowdownCoverage,
    getAllSample: getAllSample.slice(0, 1).map((s) => ({
      id: (s as { id?: string }).id,
      name: readShipName(s),
    })),
    savedSamples,
  };
}

function readShipName(ship: unknown): string {
  if (typeof ship !== "object" || ship === null) return "<unknown>";
  const s = ship as Record<string, unknown>;
  if (typeof s.name === "string") return s.name;
  const names = s.names as Record<string, string> | undefined;
  if (names && typeof names.en === "string") return names.en;
  return "<unknown>";
}

// ---------- helpers ----------

interface EntityCoverage {
  readonly ships: string;
  readonly shipList: string;
  readonly equipment: string;
  readonly skills: string;
  readonly augments: string;
  readonly skins: string;
  readonly factions: string;
  readonly hullTypes: string;
  readonly rarities: string;
  readonly retrofit: string;
  readonly fleetTech: string;
  readonly meowfficers: string;
  readonly research: string;
  readonly icons: string;
  readonly aliases: string;
}

function summarizeJson(name: string, full: string): DatasetSummary {
  const bytes = statSync(full).size;
  // Streaming isn't necessary at these sizes; just parse.
  const parsed: unknown = JSON.parse(readFileSync(full, "utf8"));
  if (Array.isArray(parsed)) {
    const shape =
      parsed.length > 0 && typeof parsed[0] === "object" && parsed[0] !== null
        ? Object.keys(parsed[0] as Record<string, unknown>).slice(0, 24)
        : null;
    return {
      path: name,
      bytes,
      containerType: "list",
      count: parsed.length,
      firstKey: null,
      recordShape: shape,
    };
  }
  if (parsed && typeof parsed === "object") {
    const rec = parsed as Record<string, unknown>;
    const keys = Object.keys(rec);
    const first = keys[0] ?? null;
    const firstVal = first !== null ? rec[first] : undefined;
    const shape =
      firstVal && typeof firstVal === "object"
        ? Object.keys(firstVal as Record<string, unknown>).slice(0, 24)
        : null;
    return {
      path: name,
      bytes,
      containerType: "dict",
      count: keys.length,
      firstKey: first,
      recordShape: shape,
    };
  }
  return {
    path: name,
    bytes,
    containerType: "other",
    count: 0,
    firstKey: null,
    recordShape: null,
  };
}

function uniqValuesFromArray(
  arr: readonly Record<string, unknown>[],
  key: string,
  cap: number,
): string[] {
  const set = new Set<string>();
  for (const r of arr) {
    const v = r[key];
    if (typeof v === "string") set.add(v);
    if (set.size >= cap) break;
  }
  return Array.from(set).sort();
}

function listFiles(dir: string, root: string, cap: number): string[] {
  const out: string[] = [];
  const stack = [dir];
  while (stack.length > 0 && out.length < cap) {
    const cur = stack.pop() as string;
    for (const entry of readdirSync(cur)) {
      if (entry.startsWith(".")) continue;
      const full = join(cur, entry);
      const st = statSync(full);
      if (st.isDirectory()) stack.push(full);
      else out.push(relative(root, full));
    }
  }
  return out.sort();
}

// ---------- Cross-source ----------

function buildCrossSource(
  sourceAudits: Record<string, unknown>,
): AuditReport["crossSource"] {
  const has = (name: string, path: string): boolean => {
    const a = sourceAudits[name] as { status?: string } | undefined;
    if (!a || a.status !== "audited") return false;
    return path in (a as unknown as Record<string, unknown>);
  };

  const entityAvailability: Record<string, string[]> = {
    ships: sourcesWithCoverage(sourceAudits, "ships"),
    equipment: sourcesWithCoverage(sourceAudits, "equipment"),
    skills: sourcesWithCoverage(sourceAudits, "skills"),
    augments: sourcesWithCoverage(sourceAudits, "augments"),
    skins: sourcesWithCoverage(sourceAudits, "skins"),
    factions: sourcesWithCoverage(sourceAudits, "factions"),
    hullTypes: sourcesWithCoverage(sourceAudits, "hullTypes"),
    rarities: sourcesWithCoverage(sourceAudits, "rarities"),
    retrofit: sourcesWithCoverage(sourceAudits, "retrofit"),
    fleetTech: sourcesWithCoverage(sourceAudits, "fleetTech"),
    meowfficers: sourcesWithCoverage(sourceAudits, "meowfficers"),
    research: sourcesWithCoverage(sourceAudits, "research"),
    icons: sourcesWithCoverage(sourceAudits, "icons"),
    aliases: sourcesWithCoverage(sourceAudits, "aliases"),
  };

  const identifiers: Record<string, string[]> = {
    "numeric-ship-id": [
      "lycoris-package (id: string of digits)",
      "mrlar-azur-lane-data (id, gid, global_name)",
      "azur-lane-tools-data (ShareCfg/ship_data_template keys)",
      "fernando-azur-lane (id, gid, cid, sid)",
    ],
    "english-name": [
      "lycoris-package (names.en)",
      "mrlar-azur-lane-data (name / global_name)",
      "fernando-azur-lane (name)",
      "azur-lane-tools-data (via ship_data_trans if present)",
    ],
    aliases: ["mrlar-azur-lane-data (meta/ship_aliases.json, meta/equip_aliases.json)"],
    "hull-type-id": [
      "mrlar-azur-lane-data (hull field on ships)",
      "fernando-azur-lane (hulltype.json, ship.type)",
      "azur-lane-tools-data (raw ship_data_template.type)",
    ],
    "nation-id": [
      "mrlar-azur-lane-data (nation on ships)",
      "fernando-azur-lane (nationality.json / ship.nationality)",
      "azur-lane-tools-data (raw ship_data_template.nationality)",
    ],
  };

  const questions: Record<string, string> = {
    strongestNormalizedShipRepresentation:
      "mrlar-azur-lane-data (rich schema, aliases, retrofit cost, drops, skills, augments; matches Fernando + Lycoris on canonical IDs)",
    closestToRawEnGameData:
      "azur-lane-tools-data (EN/ShareCfg raw *_template.json files exactly mirror the game's shipped config)",
    mostUsefulForIconsAndAssets:
      "no source ships raw image files — Lycoris provides thumbnail URLs on ships (pointing to a separate azurlane-images repo); Fernando references icon paths in JSON; MrLar exposes icon fields on entities. A future asset-fetch step will need to resolve these URLs / paths.",
    identifiersMatchableAcrossSources:
      "numeric ship id (canonical), english name (with normalization), hull type id, nation id. Aliases are only in MrLar.",
    missingFromLycoris:
      "equipment, skills, augments, skins-as-entities, retrofit graph, factions catalog, hull types catalog, rarity catalog, fleet tech, meowfficers, research, aliases",
    incompleteOrDeprecatedDatasets:
      "azur-lane-tools-data EN/buffCfg.json and EN/skillCfg.json are essentially empty stubs (2 bytes each); ShareCfg is the real data. MrLar special_secretaries has no data file present but has a type declaration (special_secretaries.d.ts). GameCfg and sharecfgdata were intentionally not fetched; both contain data not needed for the current phase.",
    dataRequiringSeparateKnowledgeLayer:
      "subjective tier rankings, PvP/PvE recommendation weights, event scheduling, meta commentary, personal account state, image/asset binaries. None of the current upstream sources provide any of these.",
  };

  void has;
  return { identifiers, entityAvailability, questions };
}

function sourcesWithCoverage(
  sourceAudits: Record<string, unknown>,
  entity: string,
): string[] {
  const out: string[] = [];
  for (const [name, audit] of Object.entries(sourceAudits)) {
    const a = audit as { status?: string; entityCoverage?: Record<string, string> } | undefined;
    if (!a || a.status !== "audited" || !a.entityCoverage) continue;
    const v = a.entityCoverage[entity];
    if (!v || v === "none") continue;
    out.push(`${name}:${v}`);
  }
  return out.sort();
}

// ---------- Markdown ----------

function renderMarkdown(report: AuditReport, manifest: UpstreamSourcesManifest): string {
  const lines: string[] = [];
  lines.push("# Data-source audit");
  lines.push("");
  lines.push(`Generated at: ${report.generatedAt}`);
  lines.push("");
  lines.push(
    "This audit is generated by `npm run data:audit` from the actual contents of the local upstream clones and the installed Lycoris package. It replaces the placeholder `docs/data-sources.md` for factual content — the older doc remains as a short pointer.",
  );
  lines.push("");
  lines.push("## Source pins");
  lines.push("");
  lines.push("| Source | Category | Branch | Commit | Package | Disk |");
  lines.push("|---|---|---|---|---|---|");
  for (const s of manifest.sources) {
    lines.push(
      `| ${s.name} | ${s.category} | ${s.branch ?? "-"} | ${s.resolvedCommit ?? "-"} | ${s.packageName ? `${s.packageName}@${s.packageVersion}` : "-"} | ${s.diskSizeBytes !== null ? formatBytes(s.diskSizeBytes) : "-"} |`,
    );
  }
  lines.push("");

  lines.push("## Per-source findings");
  lines.push("");
  for (const [name, audit] of Object.entries(report.sources)) {
    lines.push(`### ${name}`);
    lines.push("");
    lines.push("```json");
    lines.push(JSON.stringify(audit, null, 2));
    lines.push("```");
    lines.push("");
  }

  lines.push("## Lycoris functional probes");
  lines.push("");
  lines.push("```json");
  lines.push(JSON.stringify(report.lycorisProbes, null, 2));
  lines.push("```");
  lines.push("");

  lines.push("## Cross-source comparison");
  lines.push("");
  lines.push("### Entity availability (source:coverage)");
  lines.push("");
  for (const [entity, list] of Object.entries(report.crossSource.entityAvailability)) {
    lines.push(`- **${entity}**: ${list.length > 0 ? list.join(", ") : "(no source)"}`);
  }
  lines.push("");
  lines.push("### Identifiers per source");
  lines.push("");
  for (const [ident, list] of Object.entries(report.crossSource.identifiers)) {
    lines.push(`- **${ident}**:`);
    for (const l of list) lines.push(`  - ${l}`);
  }
  lines.push("");
  lines.push("### Explicit answers");
  lines.push("");
  for (const [q, a] of Object.entries(report.crossSource.questions)) {
    lines.push(`- **${q}** — ${a}`);
  }
  lines.push("");
  lines.push(
    "No precedence has been assigned. Conflicts and gaps are reported as observed; reconciliation is a later phase.",
  );
  lines.push("");
  return lines.join("\n");
}

function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}
