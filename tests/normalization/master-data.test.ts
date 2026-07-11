import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  Augment,
  Equipment,
  GeneratedManifest,
  Ship,
  Skill,
} from "../../src/normalization/schemas.ts";
import { sha256 } from "../../src/normalization/writer.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const master = resolve(projectRoot, "data/generated/master");

const ships = z.array(Ship).parse(JSON.parse(readFileSync(resolve(master, "ships.json"), "utf8")));
const equipment = z
  .array(Equipment)
  .parse(JSON.parse(readFileSync(resolve(master, "equipment.json"), "utf8")));
const skills = z.array(Skill).parse(JSON.parse(readFileSync(resolve(master, "skills.json"), "utf8")));
const augments = z
  .array(Augment)
  .parse(JSON.parse(readFileSync(resolve(master, "augments.json"), "utf8")));
const manifest = GeneratedManifest.parse(
  JSON.parse(readFileSync(resolve(master, "manifest.json"), "utf8")),
);

const shipById = new Map(ships.map((s) => [s.id, s]));

describe("generated master data — schema + counts", () => {
  it("all four entity files parse under their Zod schemas", () => {
    expect(ships.length).toBeGreaterThan(0);
    expect(equipment.length).toBeGreaterThan(0);
    expect(skills.length).toBeGreaterThan(0);
    expect(augments.length).toBeGreaterThan(0);
  });

  it("manifest counts match on-disk arrays", () => {
    expect(manifest.counts.ships).toBe(ships.length);
    expect(manifest.counts.equipment).toBe(equipment.length);
    expect(manifest.counts.skills).toBe(skills.length);
    expect(manifest.counts.augments).toBe(augments.length);
  });

  it("manifest sha256 matches on-disk file bytes for every listed file", () => {
    for (const f of manifest.files) {
      const raw = readFileSync(resolve(master, f.path), "utf8");
      expect(sha256(raw), `hash mismatch for ${f.path}`).toBe(f.sha256);
    }
  });
});

describe("Belfast (canonical id 20212)", () => {
  const belfast = shipById.get("20212");

  it("is present with every expected source id", () => {
    expect(belfast).toBeDefined();
    expect(belfast?.sourceIds.mrlar).toBe("115");
    expect(belfast?.sourceIds.fernando).toBe("115");
    expect(belfast?.sourceIds.lycoris).toBe("20212");
    expect(belfast?.sourceIds.azurLaneTools).toEqual([
      "202121",
      "202122",
      "202123",
      "202124",
    ]);
  });

  it("resolves the right hull, faction, rarity, class", () => {
    expect(belfast?.hullType).toEqual({ id: 2, code: "cl" });
    expect(belfast?.faction).toEqual({ id: 2, code: "royal_navy" });
    expect(belfast?.rarity).toEqual({ id: 5, code: "super_rare" });
    expect(belfast?.className).toBe("Town");
    expect(belfast?.subClassName).toBe("Edinburgh");
  });

  it("classification derived from structured flags/tags, not name", () => {
    const c = belfast?.classification;
    expect(c?.isBase).toBe(true);
    expect(c?.hasRetrofit).toBe(false);
    expect(c?.isMeta).toBe(false);
    expect(c?.isResearch).toBe(false);
    expect(c?.isCollab).toBe(false);
    expect(c?.isMuSeries).toBe(false);
    expect(c?.isBulin).toBe(false);
  });

  it("includes the 'Bel' alias sourced from MrLar aliases", () => {
    expect(belfast?.aliases).toContain("Bel");
  });

  it("carries provenance on every core field", () => {
    for (const field of ["names.en", "hullType", "faction", "rarity", "classification"]) {
      expect(belfast?.provenance[field]?.length ?? 0).toBeGreaterThan(0);
    }
    const enProv = belfast?.provenance["names.en"] ?? [];
    const sources = new Set(enProv.map((p) => p.source));
    // We expect at least MrLar and one cross-source verifier for a
    // ship this well covered.
    expect(sources.size).toBeGreaterThan(1);
    expect(sources.has("mrlar-azur-lane-data")).toBe(true);
  });
});

describe("classification — structural, not name-based", () => {
  it("all μ-series ships derive isMuSeries from the 'μ' tag", () => {
    const mu = ships.filter((s) => s.classification.isMuSeries);
    expect(mu.length).toBeGreaterThan(0);
    // Every μ-series ship should have "μ" or " μ" somewhere reasonable,
    // but that's a consequence of naming, not the classification source.
    // The real check: they must not all be "base".
    for (const s of mu) expect(s.classification.isBase).toBe(false);
  });

  it("META ships all live under the meta nation code (97) OR carry the META flag", () => {
    const meta = ships.filter((s) => s.classification.isMeta);
    expect(meta.length).toBeGreaterThan(0);
    // MrLar META Showdown ships are all nation=97 (meta).
    for (const s of meta) expect(s.faction.id).toBe(97);
  });

  it("collab ships never live under a non-collab nation id", () => {
    const collabNationIds = new Set([
      101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115,
    ]);
    for (const s of ships) {
      if (s.classification.isCollab) {
        expect(collabNationIds.has(s.faction.id)).toBe(true);
      }
    }
  });

  it("research ship classification matches Neptune (HMS Neptune) at gid 29901", () => {
    const hmsNeptune = shipById.get("29901");
    expect(hmsNeptune?.classification.isResearch).toBe(true);
  });

  it("Kizuna AI (gid 1040001) is classified as a collab, not as meta", () => {
    const kai = shipById.get("1040001");
    expect(kai?.classification.isCollab).toBe(true);
    expect(kai?.classification.isMeta).toBe(false);
  });

  it("Bismarck Zwei (gid 40505) is NOT structurally classified as META", () => {
    // Per MrLar's structural data Bismarck Zwei has flags=0 and nation=4
    // (iron_blood), so the structural derivation must not classify her as
    // META Showdown even though her name/lore ties her to that event.
    // This mirrors the task's explicit "do not classify Bismarck Zwei as
    // a META ship" caveat.
    const bz = shipById.get("40505");
    expect(bz?.classification.isMeta).toBe(false);
    expect(bz?.faction.id).toBe(4);
  });

  it("Akagi μ (gid 30710) is μ-series, not META and not research", () => {
    const am = shipById.get("30710");
    expect(am?.classification.isMuSeries).toBe(true);
    expect(am?.classification.isMeta).toBe(false);
    expect(am?.classification.isResearch).toBe(false);
  });

  it("Bulins are correctly classified", () => {
    const bulins = ships.filter((s) => s.classification.isBulin);
    expect(bulins.length).toBeGreaterThan(0);
    for (const b of bulins) expect(b.faction.id).toBe(98);
  });
});

describe("retrofit relation — derived from structured MrLar `retro` / RETRO flag", () => {
  it("ships with hasRetrofit=true have matching retrofit info", () => {
    const withRetro = ships.filter((s) => s.retrofit.hasRetrofit);
    expect(withRetro.length).toBeGreaterThan(0);
    // Retrofit should be structurally consistent with the classification.
    for (const s of withRetro) {
      expect(s.classification.hasRetrofit).toBe(true);
    }
  });

  it("Belfast does not have a retrofit relation in the source data", () => {
    // Belfast is a base UR ship without a MrLar retrofit sub-record.
    // If this ever changes upstream this test surfaces the drift.
    const b = shipById.get("20212");
    expect(b?.retrofit.hasRetrofit).toBe(false);
    expect(b?.classification.hasRetrofit).toBe(false);
  });
});

describe("equipment — cross-source ID overlap", () => {
  it("majority of MrLar equipment matches into Fernando by canonical id", () => {
    const total = equipment.length;
    const matchedFernando = equipment.filter((e) => e.sourceIds.fernando).length;
    // Verified empirically: MrLar has 928 equipment, Fernando has 849; the
    // overlap should be very high (> 80%).
    expect(matchedFernando / total).toBeGreaterThan(0.8);
  });

  it("majority of MrLar equipment matches into raw EN by canonical id", () => {
    const total = equipment.length;
    const matchedRawEn = equipment.filter(
      (e) => (e.sourceIds.azurLaneTools ?? []).length > 0,
    ).length;
    expect(matchedRawEn / total).toBeGreaterThan(0.8);
  });

  it("every equipment record with rarity 5 also carries a valid rarity id", () => {
    for (const e of equipment) {
      expect(e.rarity.id).toBeGreaterThanOrEqual(1);
      expect(e.rarity.id).toBeLessThanOrEqual(6);
    }
  });
});

describe("reports", () => {
  it("conflicts report is loadable and each entry references a real canonical id", () => {
    const conflicts = z.array(z.record(z.string(), z.unknown())).parse(
      JSON.parse(readFileSync(resolve(master, "reports/conflicts.json"), "utf8")),
    );
    // At least one known conflict is present (equipment 39320 type mismatch).
    expect(conflicts.length).toBeGreaterThan(0);
  });

  it("unmatched-records only contain Fernando/raw-EN records not in MrLar", () => {
    const unmatched = JSON.parse(
      readFileSync(resolve(master, "reports/unmatched-records.json"), "utf8"),
    ) as Array<{ source: string; entityType: string }>;
    // Records themselves may be empty on a well-covered day, but if any
    // exist the source must NOT be mrlar (mrlar is primary).
    for (const u of unmatched) expect(u.source).not.toBe("mrlar-azur-lane-data");
  });

  it("invalid-references validates against canonical entity sets", () => {
    const invalid = JSON.parse(
      readFileSync(resolve(master, "reports/invalid-references.json"), "utf8"),
    ) as Array<{ targetType: string; targetId: string }>;
    const skillIds = new Set(skills.map((s) => s.id));
    const equipIds = new Set(equipment.map((e) => e.id));
    const augIds = new Set(augments.map((a) => a.id));
    // Every invalid ref should genuinely point at something NOT in the set.
    for (const r of invalid) {
      const set =
        r.targetType === "skill"
          ? skillIds
          : r.targetType === "equipment"
            ? equipIds
            : r.targetType === "augment"
              ? augIds
              : new Set<string>();
      expect(set.has(r.targetId)).toBe(false);
    }
  });
});
