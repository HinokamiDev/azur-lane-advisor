import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { AuditReport } from "../src/data-sources/audit.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const auditPath = resolve(projectRoot, "data/manifests/data-audit.json");
const auditMdPath = resolve(projectRoot, "docs/data-source-audit.md");
const samplesDir = resolve(projectRoot, "data/samples/upstream/lycoris");

const raw = readFileSync(auditPath, "utf8");
const report = AuditReport.parse(JSON.parse(raw));

describe("data audit", () => {
  it("audit JSON parses under the AuditReport schema", () => {
    expect(() => AuditReport.parse(JSON.parse(raw))).not.toThrow();
  });

  it("emits the human-readable markdown alongside the JSON", () => {
    expect(existsSync(auditMdPath), auditMdPath).toBe(true);
  });

  it("Lycoris ship count is a positive integer", () => {
    const audit = report.sources["lycoris-package"] as { shipCount?: number };
    expect(typeof audit.shipCount).toBe("number");
    expect(audit.shipCount).toBeGreaterThan(0);
  });

  it("Lycoris probe resolves Belfast to an id", () => {
    const probes = report.lycorisProbes as {
      byExactName?: Record<string, { found?: boolean; id?: string }>;
    };
    const belfast = probes.byExactName?.["Belfast"];
    expect(belfast?.found).toBe(true);
    expect(belfast?.id).toMatch(/^\d+$/);
  });

  it("saves the Belfast sample to disk with the expected sidecar metadata", () => {
    const belfastPath = resolve(samplesDir, "belfast.json");
    expect(existsSync(belfastPath)).toBe(true);
    const belfast = JSON.parse(readFileSync(belfastPath, "utf8")) as {
      id?: string;
      names?: { en?: string };
    };
    expect(belfast.id).toMatch(/^\d+$/);
    expect(belfast.names?.en).toBe("Belfast");

    const meta = JSON.parse(readFileSync(resolve(samplesDir, "_meta.json"), "utf8")) as {
      packageName?: string;
      packageVersion?: string;
    };
    expect(meta.packageName).toBe("@lycoristech/azurapi");
    expect(meta.packageVersion).toBe("0.1.0");
  });

  it("cross-source comparison answers every declared question", () => {
    const expectedQuestions = [
      "strongestNormalizedShipRepresentation",
      "closestToRawEnGameData",
      "mostUsefulForIconsAndAssets",
      "identifiersMatchableAcrossSources",
      "missingFromLycoris",
      "incompleteOrDeprecatedDatasets",
      "dataRequiringSeparateKnowledgeLayer",
    ];
    for (const key of expectedQuestions) {
      const answer = report.crossSource.questions[key];
      expect(answer, `missing answer for ${key}`).toBeDefined();
      expect((answer ?? "").length).toBeGreaterThan(20);
    }
  });
});
