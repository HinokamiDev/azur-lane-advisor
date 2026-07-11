import { readFile, readdir } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { normalizeSearchText, searchShips, stripWhitespace } from "../../web/src/lib/search.ts";
import {
  initialFormValues,
  isUnchanged,
  toProgressRequest,
  todayIsoDate,
  validateForm,
} from "../../web/src/lib/account-form.ts";
import type { WebShip } from "../../src/web-catalog/schemas.ts";
import type { ApiShipDetail } from "../../src/web-api/schemas.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const belfast: WebShip = {
  id: "20212",
  name: "Belfast",
  aliases: ["Bel"],
  faction: "Royal Navy",
  hull: "CL",
  rarity: "Super Rare",
  rarityCode: "super_rare",
  thumbnails: ["https://example.test/t.png"],
  paintings: ["https://example.test/p.webp"],
};

const ayanami: WebShip = {
  id: "30105",
  name: "Ayanami",
  aliases: [],
  faction: "Sakura Empire",
  hull: "DD",
  rarity: "Elite",
  rarityCode: "elite",
  thumbnails: [],
  paintings: [],
};

const ships = [belfast, ayanami];
const ids = (q: string): string[] => searchShips(ships, q).map((s) => s.id);

describe("search — whitespace-insensitive matching (the reported bug)", () => {
  it("finds Belfast for 'BEL   fast'", () => {
    // The bug: "BEL   fast" normalises to "bel fast", which is not a substring
    // of "belfast" — the internal space survives collapsing.
    expect(normalizeSearchText("BEL   fast")).toBe("bel fast");
    expect("belfast".includes("bel fast")).toBe(false);

    // Stripping whitespace on both sides is what fixes it.
    expect(stripWhitespace("BEL   fast")).toBe("belfast");
    expect(ids("BEL   fast")).toEqual(["20212"]);
  });

  it("keeps every previously working case valid", () => {
    expect(ids("Belfast")).toEqual(["20212"]);
    expect(ids("BELFAST")).toEqual(["20212"]);
    expect(ids("  Belfast")).toEqual(["20212"]);
    expect(ids("20212")).toEqual(["20212"]);
    expect(ids("Bel")).toEqual(["20212"]); // alias
    expect(ids("bel")).toEqual(["20212"]);
    expect(ids("aya")).toEqual(["30105"]);
    expect(ids("30105")).toEqual(["30105"]);
  });

  it("handles the other whitespace shapes", () => {
    expect(ids("  BEL   FAST  ")).toEqual(["20212"]);
    expect(ids("bel\tfast")).toEqual(["20212"]);
    expect(ids("b e l f a s t")).toEqual(["20212"]);
  });

  it("still returns everything for an empty query and nothing for no match", () => {
    expect(searchShips(ships, "")).toHaveLength(2);
    expect(searchShips(ships, "   ")).toHaveLength(2);
    expect(ids("notashipxyz")).toEqual([]);
    // Whitespace-stripping must not make unrelated ships match.
    expect(ids("bel fast destroyer")).toEqual([]);
  });
});

// A ship detail as the API would return it.
const detail: ApiShipDetail = {
  id: "20212",
  name: "Belfast",
  faction: "Royal Navy",
  hull: "CL",
  rarity: "Super Rare",
  rarityCode: "super_rare",
  thumbnails: [],
  paintings: [],
  skills: [
    { id: "10610", name: "Burn Order", maxLevel: 10, icons: [], savedLevel: 5 },
    { id: "29102", name: "All Out Assault II", maxLevel: 1, icons: [], savedLevel: null },
  ],
  dock: {
    level: 100,
    skills: [{ skillId: "10610", level: 5 }],
    addedAt: "2026-07-01T00:00:00.000Z",
    observedAt: "2026-07-01T00:00:00.000Z",
    recordedAt: "2026-07-01T00:00:00.000Z",
    lastConfirmedAt: null,
    history: [],
  },
};

describe("account form logic", () => {
  it("preloads existing values", () => {
    const values = initialFormValues(detail, "2026-07-11");
    expect(values.level).toBe("100");
    expect(values.skills["10610"]).toBe("5");
    expect(values.skills["29102"]).toBe(""); // not recorded
    expect(values.observedAt).toBe("2026-07-11");
  });

  it("catches an out-of-range skill level before submitting", () => {
    const values = initialFormValues(detail, "2026-07-11");
    values.skills["29102"] = "9"; // max is 1
    const errors = validateForm(detail, values);
    expect(errors["29102"]).toMatch(/between 1 and 1/);
  });

  it("catches a non-positive ship level", () => {
    const values = initialFormValues(detail, "2026-07-11");
    values.level = "0";
    expect(validateForm(detail, values)["level"]).toMatch(/1 or higher/);
    values.level = "abc";
    expect(validateForm(detail, values)["level"]).toMatch(/whole number/);
  });

  it("only ever submits skills that belong to the ship", () => {
    const values = initialFormValues(detail, "2026-07-11");
    values.skills["99999"] = "7"; // not one of this ship's skills
    const body = toProgressRequest(detail, values);
    expect(body.skills.map((s) => s.skillId)).toEqual(["10610"]);
  });

  it("detects an unchanged form so no update is fabricated", () => {
    const values = initialFormValues(detail, "2026-07-11");
    expect(isUnchanged(detail, values)).toBe(true);

    values.level = "120";
    expect(isUnchanged(detail, values)).toBe(false);
  });

  it("is never 'unchanged' for a ship that is not yet owned", () => {
    const fresh: ApiShipDetail = { ...detail, dock: null };
    expect(isUnchanged(fresh, initialFormValues(fresh, "2026-07-11"))).toBe(false);
  });

  it("formats today's date for the date input", () => {
    expect(todayIsoDate(new Date(2026, 6, 5))).toBe("2026-07-05");
  });
});

describe("browser bundle boundaries", () => {
  async function browserSources(): Promise<string[]> {
    const files: string[] = [];
    const walk = async (d: string): Promise<void> => {
      for (const entry of await readdir(d, { withFileTypes: true })) {
        const p = join(d, entry.name);
        if (entry.isDirectory()) await walk(p);
        else if ([".ts", ".tsx"].includes(extname(entry.name))) files.push(p);
      }
    };
    await walk(resolve(projectRoot, "web/src"));
    // The two shared schema modules the browser imports from the Node tree.
    files.push(resolve(projectRoot, "src/web-catalog/schemas.ts"));
    files.push(resolve(projectRoot, "src/web-api/schemas.ts"));
    return files;
  }

  it("no Node filesystem module reaches the browser bundle", async () => {
    const files = await browserSources();
    expect(files.length).toBeGreaterThan(5);

    for (const file of files) {
      const source = await readFile(file, "utf8");
      // Nothing the browser loads may import node:* or the fs/path APIs.
      expect(source, `${file} must not import node builtins`).not.toMatch(
        /from\s+["']node:|require\(["']node:|from\s+["'](fs|path|os|crypto)["']/,
      );
    }
  });

  it("the browser never imports the Node-only account or asset internals", async () => {
    const files = await browserSources();
    for (const file of files) {
      const source = await readFile(file, "utf8");
      // Account rules, storage, providers and resolver stay server-side.
      expect(source, `${file} must not import src/account`).not.toMatch(
        /from\s+["'].*src\/account\//,
      );
      expect(source, `${file} must not import src/assets`).not.toMatch(
        /from\s+["'].*\/assets\/(resolver|loader|providers)/,
      );
      expect(source, `${file} must not import the web-api handlers`).not.toMatch(
        /web-api\/(handlers|plugin)/,
      );
    }
  });

  it("account state is never baked into the generated public catalog", async () => {
    const schema = await readFile(resolve(projectRoot, "src/web-catalog/schemas.ts"), "utf8");
    for (const banned of ["level", "observedAt", "lastConfirmedAt", "dock", "history"]) {
      expect(schema).not.toContain(`${banned}:`);
    }
    // The equipment catalog carries no personal inventory either.
    for (const banned of ["copyId", "copies", "ownedCount", "enhancement:"]) {
      expect(schema).not.toContain(banned);
    }
  });

  it("the public catalogs do not depend on the account API", async () => {
    // If the account API fails, the catalogs must still render. That is only
    // structurally guaranteed if the catalog loaders never import the API client.
    for (const file of ["web/src/lib/catalog.ts", "web/src/lib/equipment-catalog.ts"]) {
      const source = await readFile(resolve(projectRoot, file), "utf8");
      expect(source, `${file} must not import the account API client`).not.toMatch(
        /from\s+["']\.\/(api|equipment-api)\.ts["']/,
      );
    }
  });
});
