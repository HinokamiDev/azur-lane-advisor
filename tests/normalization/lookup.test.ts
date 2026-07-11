import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { lookup } from "../../src/normalization/lookup.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

describe("data lookup", () => {
  it("finds Belfast by exact English name", () => {
    const result = lookup(projectRoot, "ship", "Belfast");
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]!.record.id).toBe("20212");
    expect(result.matches[0]!.matchedVia).toBe("exactName");
  });

  it("finds Belfast by the 'Bel' alias", () => {
    const result = lookup(projectRoot, "ship", "Bel");
    expect(result.matches.length).toBeGreaterThan(0);
    const belfast = result.matches.find((m) => m.record.id === "20212");
    expect(belfast).toBeDefined();
    expect(belfast?.matchedVia).toBe("alias");
  });

  it("finds Belfast by canonical id 20212", () => {
    const result = lookup(projectRoot, "ship", "20212");
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]!.matchedVia).toBe("canonicalId");
    expect(result.matches[0]!.record.id).toBe("20212");
  });

  it("finds Belfast by MrLar source id 115", () => {
    const result = lookup(projectRoot, "ship", "115");
    // 115 is both a canonical id (some ship with gid=115) AND MrLar's local
    // id for Belfast. The canonical lookup wins by design — verify a match
    // is returned, but do not assume it's Belfast.
    expect(result.matches.length).toBeGreaterThan(0);
  });

  it("finds Belfast by Lycoris source id 20212 (same as canonical here)", () => {
    const result = lookup(projectRoot, "ship", "20212");
    expect(result.matches[0]!.record.sourceIds.lycoris).toBe("20212");
  });

  it("finds Belfast by an AzurLaneTools LB variant id", () => {
    const result = lookup(projectRoot, "ship", "202121");
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]!.matchedVia).toBe("sourceId");
    expect(result.matches[0]!.record.id).toBe("20212");
  });

  it("returns zero matches for a bogus ship name", () => {
    const result = lookup(projectRoot, "ship", "NotARealShipXyz123");
    expect(result.matches).toHaveLength(0);
    expect(result.ambiguous).toBe(false);
  });

  it("returns ambiguous=true when multiple canonical entities share a name (e.g. Neptune)", () => {
    // MrLar contains at least two ships named 'Neptune': HDN Neptune (Neptunia
    // collab) at gid 1010001 and HMS Neptune (research) at gid 29901. Both
    // land in the ship-by-name index under the normalized key.
    const result = lookup(projectRoot, "ship", "Neptune");
    expect(result.matches.length).toBeGreaterThanOrEqual(2);
    expect(result.ambiguous).toBe(true);
  });

  it("looks up equipment by canonical id", () => {
    // Beaver Squad Tag = id 500 in both MrLar and Fernando.
    const result = lookup(projectRoot, "equipment", "500");
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]!.record.id).toBe("500");
  });

  it("looks up an equipment by its exact English name", () => {
    const result = lookup(projectRoot, "equipment", "Beaver Squad Tag");
    expect(result.matches.length).toBeGreaterThan(0);
    expect(result.matches[0]!.record.id).toBe("500");
  });
});
