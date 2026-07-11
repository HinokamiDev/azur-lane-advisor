import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LYCORIS_PACKAGE_NAME,
  LYCORIS_PACKAGE_VERSION,
  SOURCES,
} from "../src/data-sources/config.ts";
import {
  UpstreamSourcesManifest,
  type SourceManifestEntry,
} from "../src/data-sources/manifest.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = resolve(projectRoot, "data/manifests/upstream-sources.json");

const rawManifest = readFileSync(manifestPath, "utf8");
const manifest = UpstreamSourcesManifest.parse(JSON.parse(rawManifest));
const byName = new Map(manifest.sources.map((s) => [s.name, s]));

describe("upstream-sources manifest", () => {
  it("parses under the UpstreamSourcesManifest schema", () => {
    expect(() => UpstreamSourcesManifest.parse(JSON.parse(rawManifest))).not.toThrow();
  });

  it("is deterministically ordered by source name", () => {
    const names = manifest.sources.map((s) => s.name);
    const sorted = [...names].sort((a, b) => a.localeCompare(b));
    expect(names).toEqual(sorted);
  });

  it("contains every source declared in SOURCES", () => {
    for (const cfg of SOURCES) {
      const entry = byName.get(cfg.name);
      expect(entry, `missing manifest entry for ${cfg.name}`).toBeDefined();
    }
  });

  it("every required source has a usable status", () => {
    const usable = new Set(["installed", "updated", "unchanged"]);
    for (const cfg of SOURCES.filter((s) => s.required)) {
      const entry = byName.get(cfg.name) as SourceManifestEntry;
      expect(
        usable.has(entry.status),
        `required source ${cfg.name} has non-usable status ${entry.status}`,
      ).toBe(true);
    }
  });

  it("git-cloned entries carry a 40-char hex commit SHA", () => {
    for (const entry of manifest.sources) {
      if (entry.cloneStrategy !== "npm-package" && entry.status !== "skipped") {
        expect(entry.resolvedCommit, `${entry.name} missing commit`).toMatch(
          /^[0-9a-f]{40}$/,
        );
      }
    }
  });

  it("records sparse paths exactly matching the config for sparse strategies", () => {
    for (const cfg of SOURCES) {
      if (cfg.cloneStrategy !== "shallow-partial-sparse") continue;
      const entry = byName.get(cfg.name) as SourceManifestEntry;
      expect(entry.sparsePaths).not.toBeNull();
      expect(entry.sparsePaths).toEqual([...(cfg.sparsePaths ?? [])]);
    }
  });

  it("records the installed Lycoris package version", () => {
    const entry = byName.get("lycoris-package") as SourceManifestEntry;
    expect(entry.packageName).toBe(LYCORIS_PACKAGE_NAME);
    expect(entry.packageVersion).toBe(LYCORIS_PACKAGE_VERSION);
    expect(entry.status).toBe("installed");
  });

  it("carries a positive disk size for every retrieved source", () => {
    for (const entry of manifest.sources) {
      if (entry.status === "skipped" || entry.status === "failed") continue;
      expect(entry.diskSizeBytes).not.toBeNull();
      expect((entry.diskSizeBytes ?? 0) > 0).toBe(true);
    }
  });
});
