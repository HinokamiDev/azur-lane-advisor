import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AlignmentAuditError,
  formatAlignmentAudit,
  runAlignmentAudit,
} from "../../src/equipment-fit/alignment-audit.ts";

/**
 * The community-alignment audit is MEASUREMENT ONLY: it must be deterministic,
 * touch no account data, make no network call, and write nothing. These tests
 * pin those guarantees and the fixture extraction.
 */
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const audit = runAlignmentAudit(projectRoot);

describe("fixture extraction", () => {
  it("extracts the real test-fixture equipment deterministically", () => {
    const a = runAlignmentAudit(projectRoot);
    const b = runAlignmentAudit(projectRoot);
    expect(JSON.stringify(a.fixtures)).toBe(JSON.stringify(b.fixtures));
    // Sorted by id, unique.
    const ids = a.fixtures.map((f) => f.id);
    expect(ids).toEqual([...ids].sort((x, y) => x.localeCompare(y)));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("carries the fields the report needs, from master data", () => {
    const cl = audit.fixtures.find((f) => f.id === "12000");
    expect(cl).toBeDefined();
    expect(cl!.type).toBe("cl_gun");
    // The CL gun genuinely has no normalized stat lines — the crux of the audit.
    expect(cl!.stats).toEqual([]);
    expect(cl!.hasWeapon).toBe(true);
    // Every fixture records which tests use it.
    for (const f of audit.fixtures) expect(f.tests.length).toBeGreaterThan(0);
  });
});

describe("fit scenarios", () => {
  it("runs deterministically", () => {
    const a = runAlignmentAudit(projectRoot);
    const b = runAlignmentAudit(projectRoot);
    expect(JSON.stringify(a.scenarios)).toBe(JSON.stringify(b.scenarios));
    expect(formatAlignmentAudit(a)).toBe(formatAlignmentAudit(b));
  });

  it("covers the audit's key cases with real fit-engine output", () => {
    const byLabel = new Map(audit.scenarios.map((s) => [s.label, s]));
    // Empty-stat CL gun -> the engine cannot see its (weapon) value.
    const clMain = byLabel.get("CL gun in a CL main slot")!;
    expect(clMain.compatible).toBe(true);
    expect(clMain.fitScore).toBe(0);
    expect(clMain.warnings).toContain("weapon-performance-not-modeled");
    // Sub-only DP gun is correctly rejected as a DD main gun.
    const dpMain = byLabel.get("DP DD gun in a DD main slot")!;
    expect(dpMain.compatible).toBe(false);
    // Missile is a special legality case on a plain DD.
    const missile = byLabel.get("Missile on a DD main slot")!;
    expect(missile.compatible).toBe(false);
    // Fighter value is unmodeled aircraft payload.
    const fighter = byLabel.get("Fighter on a CV aircraft slot")!;
    expect(fighter.warnings).toContain("aircraft-performance-not-modeled");
  });

  it("produces no NaN fit scores", () => {
    for (const s of audit.scenarios) {
      expect(Number.isNaN(s.fitScore)).toBe(false);
      expect(s.fitScore).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("failure handling", () => {
  it("fails clearly when master data is missing", () => {
    // `tests/` has no data/generated/master under it.
    expect(() => runAlignmentAudit(resolve(projectRoot, "tests"))).toThrow(AlignmentAuditError);
  });
});

describe("safety — no account, no network, no writes", () => {
  it("references no account data, network, or file-write in the audit source", () => {
    // ESM namespaces cannot be spied, so this is a source-level guard over the
    // audit module and its CLI: comments may mention `.local/` to STATE the
    // guarantee, but no executable line may read account data, fetch, or write.
    for (const rel of [
      "src/equipment-fit/alignment-audit.ts",
      "scripts/equipment-fit-alignment-audit.ts",
    ]) {
      const src = readFileSync(resolve(projectRoot, rel), "utf8");
      const code = src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split("\n")
        .map((l) => l.replace(/\/\/.*$/, ""))
        .join("\n");
      expect(code.includes(".local/")).toBe(false);
      expect(code.includes("account.json")).toBe(false);
      // No network.
      expect(/\bfetch\s*\(/.test(code)).toBe(false);
      expect(code.includes("https://")).toBe(false);
      expect(code.includes("http://")).toBe(false);
      // No generated-data writes.
      expect(code.includes("writeFile")).toBe(false);
      expect(/\bwriteFileSync\b/.test(code)).toBe(false);
    }
  });
});
