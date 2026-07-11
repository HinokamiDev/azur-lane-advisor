import { describe, expect, it } from "vitest";
import { SOURCES } from "../src/data-sources/config.ts";

describe("SOURCES config", () => {
  it("names are unique", () => {
    const names = SOURCES.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("shallow-partial-sparse entries carry a non-empty sparsePaths list", () => {
    for (const s of SOURCES) {
      if (s.cloneStrategy !== "shallow-partial-sparse") continue;
      expect(s.sparsePaths, `${s.name} missing sparsePaths`).not.toBeNull();
      expect((s.sparsePaths ?? []).length).toBeGreaterThan(0);
    }
  });

  it("shallow-partial (non-sparse) entries record null sparsePaths", () => {
    for (const s of SOURCES) {
      if (s.cloneStrategy !== "shallow-partial") continue;
      expect(s.sparsePaths).toBeNull();
    }
  });

  it("git-based entries declare url, localPath, and branch; npm-package entries declare packageName", () => {
    for (const s of SOURCES) {
      if (s.cloneStrategy === "npm-package") {
        expect(s.packageName, `${s.name} missing packageName`).not.toBeNull();
        expect(s.packageVersion, `${s.name} missing packageVersion`).not.toBeNull();
      } else {
        expect(s.url, `${s.name} missing url`).not.toBeNull();
        expect(s.localPath, `${s.name} missing localPath`).not.toBeNull();
        expect(s.branch, `${s.name} missing branch`).not.toBeNull();
      }
    }
  });

  it("all git sources declare a localPath rooted at external/", () => {
    for (const s of SOURCES) {
      if (s.cloneStrategy === "npm-package") continue;
      expect(s.localPath).toMatch(/^external\//);
    }
  });

  it("Fernando is optional", () => {
    const f = SOURCES.find((s) => s.name === "fernando-azur-lane");
    expect(f?.required).toBe(false);
  });
});
