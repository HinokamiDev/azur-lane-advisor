import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  LYCORIS_PACKAGE_NAME,
  LYCORIS_PACKAGE_VERSION,
  SOURCES,
  type SourceConfig,
} from "./config.ts";
import {
  UpstreamSourcesManifest,
  type SourceManifestEntry,
  type SourceStatus,
} from "./manifest.ts";
import {
  GitError,
  computeDirSizeBytes,
  isGitRepo,
  requireGit,
  resolveHeadCommit,
  runGit,
} from "./git.ts";

export interface BootstrapOptions {
  readonly projectRoot: string;
  readonly manifestPath?: string;
  readonly nowIso?: string;
  readonly logger?: (line: string) => void;
  /** Override the default SOURCES table. Intended for tests. */
  readonly sources?: readonly SourceConfig[];
  /** When true, do not write the manifest to disk. */
  readonly skipManifestWrite?: boolean;
}

export interface BootstrapResult {
  readonly manifest: UpstreamSourcesManifest;
  readonly failures: readonly string[];
}

const DEFAULT_MANIFEST_REL = "data/manifests/upstream-sources.json";

export async function bootstrap(options: BootstrapOptions): Promise<BootstrapResult> {
  const log = options.logger ?? ((line) => process.stdout.write(line + "\n"));
  const now = options.nowIso ?? new Date().toISOString();
  const manifestPath = resolve(
    options.projectRoot,
    options.manifestPath ?? DEFAULT_MANIFEST_REL,
  );

  const entries: SourceManifestEntry[] = [];
  const failures: string[] = [];
  const sources = options.sources ?? SOURCES;

  for (const source of sources) {
    log(`\n[${source.name}] (${source.category})`);
    try {
      const entry = await runSource(source, options.projectRoot, now, log);
      entries.push(entry);
      log(
        `[${source.name}] status=${entry.status} commit=${entry.resolvedCommit ?? "n/a"} size=${
          entry.diskSizeBytes !== null ? formatBytes(entry.diskSizeBytes) : "n/a"
        }`,
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      log(`[${source.name}] FAILED: ${message}`);
      if (err instanceof GitError) {
        log(err.detail.result.stderr.trim());
      }
      if (!source.required) {
        entries.push(skippedEntry(source, now, message));
        log(`[${source.name}] source is optional; recorded as skipped`);
      } else {
        failures.push(`${source.name}: ${message}`);
      }
    }
  }

  const manifest = UpstreamSourcesManifest.parse({
    version: 1,
    generatedAt: now,
    sources: entries.slice().sort((a, b) => a.name.localeCompare(b.name)),
  });

  if (!options.skipManifestWrite) {
    mkdirSync(dirname(manifestPath), { recursive: true });
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    log(`\nWrote manifest: ${manifestPath}`);
  }

  return { manifest, failures };
}

async function runSource(
  source: SourceConfig,
  projectRoot: string,
  now: string,
  log: (line: string) => void,
): Promise<SourceManifestEntry> {
  switch (source.cloneStrategy) {
    case "npm-package":
      return runNpmPackage(source, projectRoot, now);
    case "shallow-partial":
    case "shallow-partial-sparse":
      return runGitSource(source, projectRoot, now, log);
  }
}

function runNpmPackage(
  source: SourceConfig,
  projectRoot: string,
  now: string,
): SourceManifestEntry {
  if (!source.packageName) {
    throw new Error(`npm-package source ${source.name} is missing packageName`);
  }
  const pkgDir = resolve(projectRoot, "node_modules", source.packageName);
  const pkgJsonPath = join(pkgDir, "package.json");
  if (!existsSync(pkgJsonPath)) {
    throw new Error(
      `${source.packageName} is not installed. Run: npm install --save-exact ${source.packageName}@${source.packageVersion ?? "<pinned>"}`,
    );
  }
  const parsed = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
    name: string;
    version: string;
  };
  if (source.packageVersion && parsed.version !== source.packageVersion) {
    throw new Error(
      `${source.packageName} installed version ${parsed.version} does not match pinned ${source.packageVersion}`,
    );
  }
  const size = computeDirSizeBytes(pkgDir);
  return {
    name: source.name,
    category: source.category,
    url: source.url,
    localPath: null,
    required: source.required,
    status: "installed",
    branch: null,
    resolvedCommit: null,
    retrievedAt: now,
    cloneStrategy: source.cloneStrategy,
    sparsePaths: null,
    diskSizeBytes: size,
    packageName: parsed.name,
    packageVersion: parsed.version,
    notes: source.notes,
  };
}

function runGitSource(
  source: SourceConfig,
  projectRoot: string,
  now: string,
  log: (line: string) => void,
): SourceManifestEntry {
  if (!source.url || !source.localPath || !source.branch) {
    throw new Error(`git source ${source.name} missing url/localPath/branch`);
  }
  const abs = resolve(projectRoot, source.localPath);

  const priorCommit = existsSync(join(abs, ".git")) ? tryResolveHead(abs) : null;
  let status: SourceStatus;

  if (!existsSync(abs)) {
    log(`[${source.name}] cloning ${source.url} @ ${source.branch} -> ${source.localPath}`);
    cloneSparse(source, abs);
    status = "installed";
  } else if (!isGitRepo(abs)) {
    throw new Error(
      `${source.localPath} exists but is not a git repository. Refusing to overwrite. Move or delete it manually if you want a fresh clone.`,
    );
  } else {
    log(`[${source.name}] updating existing clone`);
    updateSparse(source, abs);
    const currentCommit = resolveHeadCommit(abs);
    status = priorCommit && priorCommit === currentCommit ? "unchanged" : "updated";
  }

  const resolvedCommit = resolveHeadCommit(abs);
  const diskSizeBytes = computeDirSizeBytes(abs);

  return {
    name: source.name,
    category: source.category,
    url: source.url,
    localPath: source.localPath,
    required: source.required,
    status,
    branch: source.branch,
    resolvedCommit,
    retrievedAt: now,
    cloneStrategy: source.cloneStrategy,
    sparsePaths: source.sparsePaths ? [...source.sparsePaths] : null,
    diskSizeBytes,
    packageName: null,
    packageVersion: null,
    notes: source.notes,
  };
}

function cloneSparse(source: SourceConfig, abs: string): void {
  const url = source.url as string;
  const branch = source.branch as string;
  const parent = dirname(abs);
  mkdirSync(parent, { recursive: true });

  const useSparse = source.cloneStrategy === "shallow-partial-sparse";

  const cloneArgs = [
    "clone",
    "--depth",
    "1",
    "--single-branch",
    "--branch",
    branch,
    "--filter=blob:none",
  ];
  if (useSparse) {
    cloneArgs.push("--no-checkout");
  }
  cloneArgs.push(url, abs);

  try {
    requireGit(cloneArgs, parent, `clone ${source.name}`);
  } catch (err) {
    // Clean up half-created directory so a rerun starts fresh
    if (existsSync(abs)) rmSync(abs, { recursive: true, force: true });
    throw err;
  }

  if (useSparse) {
    requireGit(
      ["sparse-checkout", "init", "--no-cone"],
      abs,
      `sparse-checkout init ${source.name}`,
    );
    applySparsePatterns(abs, source);
    requireGit(["checkout", branch], abs, `checkout ${source.name}`);
  }
}

function updateSparse(source: SourceConfig, abs: string): void {
  const branch = source.branch as string;
  requireGit(
    ["fetch", "--depth", "1", "--filter=blob:none", "origin", branch],
    abs,
    `fetch ${source.name}`,
  );

  if (source.cloneStrategy === "shallow-partial-sparse") {
    // Ensure sparse mode remains enabled and patterns match current config.
    const cfg = runGit(["config", "--get", "core.sparseCheckout"], abs);
    if (!cfg.ok || cfg.stdout.trim() !== "true") {
      requireGit(
        ["sparse-checkout", "init", "--no-cone"],
        abs,
        `sparse-checkout init ${source.name}`,
      );
    }
    applySparsePatterns(abs, source);
  }

  requireGit(["reset", "--hard", "FETCH_HEAD"], abs, `reset ${source.name}`);
}

function applySparsePatterns(abs: string, source: SourceConfig): void {
  if (!source.sparsePaths || source.sparsePaths.length === 0) return;
  const args = ["sparse-checkout", "set", "--no-cone", ...source.sparsePaths];
  requireGit(args, abs, `sparse-checkout set ${source.name}`);
}

function tryResolveHead(abs: string): string | null {
  const r = runGit(["rev-parse", "HEAD"], abs);
  return r.ok ? r.stdout.trim() : null;
}

function skippedEntry(
  source: SourceConfig,
  now: string,
  reason: string,
): SourceManifestEntry {
  return {
    name: source.name,
    category: source.category,
    url: source.url,
    localPath: source.localPath,
    required: source.required,
    status: "skipped",
    branch: source.branch,
    resolvedCommit: null,
    retrievedAt: now,
    cloneStrategy: source.cloneStrategy,
    sparsePaths: source.sparsePaths ? [...source.sparsePaths] : null,
    diskSizeBytes: null,
    packageName: source.packageName,
    packageVersion: source.packageVersion,
    notes: `${source.notes} — skipped: ${reason}`,
  };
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

export const _internal = {
  formatBytes,
  DEFAULT_MANIFEST_REL,
  LYCORIS_PACKAGE_NAME,
  LYCORIS_PACKAGE_VERSION,
};
