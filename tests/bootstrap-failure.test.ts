import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrap } from "../src/data-sources/bootstrap.ts";
import type { SourceConfig } from "../src/data-sources/config.ts";

// A file:// URL that points at a directory that does not contain a git repo.
// `git clone` fails fast with a clear error without touching the network.
function nonRepoUrl(): string {
  const p = mkdtempSync(join(tmpdir(), "azalv-nonrepo-"));
  return `file://${p}`;
}

let tempRoot: string;

beforeEach(() => {
  tempRoot = mkdtempSync(join(tmpdir(), "azalv-boot-"));
});

afterEach(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

describe("bootstrap failure handling", () => {
  it("captures an optional git source as skipped when the clone fails", async () => {
    const optional: SourceConfig = {
      name: "fake-optional",
      category: "parsed-data-and-assets",
      url: nonRepoUrl(),
      localPath: "external/fake-optional",
      required: false,
      branch: "main",
      cloneStrategy: "shallow-partial",
      sparsePaths: null,
      packageName: null,
      packageVersion: null,
      notes: "fake source for failure test",
    };

    const result = await bootstrap({
      projectRoot: tempRoot,
      sources: [optional],
      logger: () => {},
    });

    expect(result.failures).toEqual([]);
    expect(result.manifest.sources).toHaveLength(1);
    const entry = result.manifest.sources[0]!;
    expect(entry.status).toBe("skipped");
    expect(entry.notes).toContain("skipped:");
  });

  it("returns a failures entry when a required git source fails to clone", async () => {
    const required: SourceConfig = {
      name: "fake-required",
      category: "normalized-dataset",
      url: nonRepoUrl(),
      localPath: "external/fake-required",
      required: true,
      branch: "main",
      cloneStrategy: "shallow-partial",
      sparsePaths: null,
      packageName: null,
      packageVersion: null,
      notes: "fake required source for failure test",
    };

    const result = await bootstrap({
      projectRoot: tempRoot,
      sources: [required],
      logger: () => {},
    });

    expect(result.failures.length).toBe(1);
    expect(result.failures[0]).toContain("fake-required");
    // The failed required source should NOT appear in the manifest as a usable
    // entry — it was excluded rather than smuggled in with a "skipped" status.
    expect(result.manifest.sources.map((s) => s.name)).not.toContain(
      "fake-required",
    );
  });
});
