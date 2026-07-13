import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AccountApi } from "../../src/web-api/handlers.ts";
import { accountApiPlugin } from "../../src/web-api/plugin.ts";
import {
  MAX_FLEET_NAME_LENGTH as API_MAX_NAME,
  type ApiFleetCandidates,
  type ApiFleetShip,
  type ApiFleetSlot,
  type ApiFleetStatus,
} from "../../src/web-api/schemas.ts";
import { MAX_FLEET_NAME_LENGTH as DOMAIN_MAX_NAME } from "../../src/account/schemas.ts";
import { VIEWS, viewContext, viewHasHeaderSearch } from "../../web/src/lib/views.ts";
import {
  excludedSummary,
  filledLabel,
  needsAttention,
  positionGroups,
  searchCandidates,
  selectionAfterDelete,
  shortPositionLabel,
  statusLabel,
  unresolvedLines,
  validateFleetNameInput,
} from "../../web/src/lib/fleet-ui.ts";
import {
  assignShip,
  createFleet,
  deleteFleet,
  fetchCandidates,
  fetchFleet,
  fetchFleets,
  removeShip,
  renameFleet,
} from "../../web/src/lib/fleet-api.ts";
import { ApiError } from "../../web/src/lib/api.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ACCOUNT_PATH_ENV_VAR = "AZUR_LANE_ACCOUNT_PATH";

const BELFAST = "20212"; // CL -> vanguard
const AYANAMI = "30105"; // DD -> vanguard
const WARSPITE = "20502"; // BB -> main
const ENTERPRISE = "10706"; // CV -> main
const U81 = "40801"; // SS -> submarine

const FLAGSHIP = "main-flagship";
const MAIN_1 = "main-wing-1";
const VAN_1 = "vanguard-lead";
const VAN_2 = "vanguard-middle";

/* ---------------------------------------------------------------------------
 * The fleet API client is exercised against the REAL plugin route table, over a
 * real HTTP server, with a temporary account file. So these tests cover routing,
 * Zod response validation and the domain together — not a hand-written stub.
 * ------------------------------------------------------------------------- */

let dir: string;
let previousEnv: string | undefined;
let previousFetch: typeof globalThis.fetch;
let server: import("node:http").Server;
let baseUrl: string;
let api: AccountApi;

/**
 * The server, the plugin and the AccountApi are built ONCE. Master data is
 * expensive to parse (877 ships, 928 items, 3103 skills) and AccountApi caches
 * it per instance — rebuilding it per test made the whole suite time out. The
 * account file is per-test: a fresh service is created per request and always
 * honours AZUR_LANE_ACCOUNT_PATH, so one instance serves every temp account.
 */
beforeAll(async () => {
  const { createServer } = await import("node:http");
  const plugin = accountApiPlugin(projectRoot);
  api = new AccountApi(projectRoot);

  // The plugin registers its middleware on a Vite-like server object, so these
  // tests drive the REAL route table rather than a hand-written stub.
  const middlewares: ((req: unknown, res: unknown, next: () => void) => void)[] = [];
  const configureServer = plugin.configureServer as unknown as (server: unknown) => void;
  configureServer({
    middlewares: { use: (fn: unknown) => middlewares.push(fn as never) },
  });

  server = createServer((req, res) => {
    const handler = middlewares[0];
    if (handler === undefined) {
      res.statusCode = 404;
      res.end("{}");
      return;
    }
    handler(req, res, () => {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: { code: "not-found", message: "no route" } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;

  // The client fetches relative paths ("/api/..."); point them at the test server.
  previousFetch = globalThis.fetch;
  globalThis.fetch = ((input: unknown, init?: RequestInit) => {
    const path = String(input);
    return previousFetch(path.startsWith("http") ? path : `${baseUrl}${path}`, init);
  }) as typeof globalThis.fetch;
});

afterAll(async () => {
  globalThis.fetch = previousFetch;
  await new Promise<void>((r) => server.close(() => r()));
});

// Temporary account path only. The real .local/account.json is never touched.
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "azur-fleet-ui-"));
  previousEnv = process.env[ACCOUNT_PATH_ENV_VAR];
  process.env[ACCOUNT_PATH_ENV_VAR] = join(dir, "account.json");
});

afterEach(async () => {
  if (previousEnv === undefined) delete process.env[ACCOUNT_PATH_ENV_VAR];
  else process.env[ACCOUNT_PATH_ENV_VAR] = previousEnv;
  await rm(dir, { recursive: true, force: true });
});

async function seedDock(): Promise<void> {
  for (const [id, level] of [
    [BELFAST, 100],
    [AYANAMI, 90],
    [WARSPITE, 110],
    [ENTERPRISE, 120],
    [U81, 60],
  ] as const) {
    await api.saveProgress(id, { level, skills: [], observedAt: "2026-07-12" });
  }
}

/* ---------------------------------------------------------------------------
 * Navigation.
 * ------------------------------------------------------------------------- */

describe("navigation", () => {
  it("renders the top-level tabs, with Fleets still third", () => {
    // Advisor was appended as a fourth tab; the first three keep their order, so
    // nothing a user already knew how to reach has moved.
    expect(VIEWS.map((v) => v.id)).toEqual(["ships", "equipment", "fleets", "advisor"]);
    expect(VIEWS.map((v) => v.label)).toEqual(["Ships", "Equipment", "Fleets", "Advisor"]);
  });

  it("gives every view a header context", () => {
    expect(viewContext("fleets")).toBe("Fleets");
    expect(viewContext("ships")).toBe("Ship Catalog");
  });

  it("hides the catalog search on Fleets, which brings its own", () => {
    expect(viewHasHeaderSearch("ships")).toBe(true);
    expect(viewHasHeaderSearch("equipment")).toBe(true);
    expect(viewHasHeaderSearch("fleets")).toBe(false);
  });

  it("keeps the tab buttons keyboard-reachable, not a routing dependency", async () => {
    const header = await readFile(resolve(projectRoot, "web/src/components/Header.tsx"), "utf8");
    // Real <button>s, and an explicit active state.
    expect(header).toContain('type="button"');
    expect(header).toContain("aria-current");
    expect(header).not.toMatch(/react-router|Link\s+to=/);
  });
});

/* ---------------------------------------------------------------------------
 * Pure display logic.
 * ------------------------------------------------------------------------- */

const status = (over: Partial<ApiFleetStatus> = {}): ApiFleetStatus => ({
  filledPositions: 4,
  emptyPositions: 2,
  mainCount: 2,
  vanguardCount: 2,
  flagshipPresent: true,
  complete: false,
  valid: true,
  unresolvedCount: 0,
  status: "incomplete",
  ...over,
});

describe("fleet summary display", () => {
  it("labels each structural status without a quality judgement", () => {
    expect(statusLabel("empty")).toBe("Empty");
    expect(statusLabel("incomplete")).toBe("Incomplete");
    expect(statusLabel("complete")).toBe("Complete");
    expect(statusLabel("needs-attention")).toBe("Needs attention");

    const all = ["empty", "incomplete", "complete", "needs-attention"] as const;
    for (const s of all) {
      expect(statusLabel(s).toLowerCase()).not.toMatch(/strong|weak|good|optimal|best|bad/);
    }
  });

  it("shows the filled count as 4/6", () => {
    expect(filledLabel(status())).toBe("4/6");
    expect(filledLabel(status({ filledPositions: 0, emptyPositions: 6 }))).toBe("0/6");
    expect(filledLabel(status({ filledPositions: 6, emptyPositions: 0 }))).toBe("6/6");
  });
});

const slot = (positionId: string, order: number, side: "main" | "vanguard", label: string): ApiFleetSlot => ({
  position: { positionId, order, side, isFlagship: positionId === FLAGSHIP, label },
  ship: null,
});

describe("formation editor grouping", () => {
  const slots: ApiFleetSlot[] = [
    slot(MAIN_1, 1, "main", "Main — Left"),
    slot(FLAGSHIP, 2, "main", "Main — Flagship"),
    slot("main-wing-2", 3, "main", "Main — Right"),
    slot(VAN_1, 4, "vanguard", "Vanguard — Lead"),
    slot(VAN_2, 5, "vanguard", "Vanguard — Middle"),
    slot("vanguard-rear", 6, "vanguard", "Vanguard — Rear"),
  ];

  it("groups the six positions into Main Fleet and Vanguard, in API order", () => {
    const groups = positionGroups(slots);
    expect(groups.map((g) => g.title)).toEqual(["Main Fleet", "Vanguard"]);
    expect(groups[0]!.slots.map((s) => s.position.positionId)).toEqual([
      MAIN_1,
      FLAGSHIP,
      "main-wing-2",
    ]);
    expect(groups[1]!.slots.map((s) => s.position.positionId)).toEqual([
      VAN_1,
      VAN_2,
      "vanguard-rear",
    ]);
    // Order is the API's, never re-sorted by the browser.
    expect(groups.flatMap((g) => g.slots).map((s) => s.position.order)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("marks exactly one position as the flagship", () => {
    const flags = slots.filter((s) => s.position.isFlagship);
    expect(flags).toHaveLength(1);
    expect(flags[0]!.position.positionId).toBe(FLAGSHIP);
  });

  it("shortens the server's label within its group", () => {
    expect(shortPositionLabel("Main — Flagship")).toBe("Flagship");
    expect(shortPositionLabel("Vanguard — Lead")).toBe("Lead");
    // A label with no group prefix survives unchanged.
    expect(shortPositionLabel("Flagship")).toBe("Flagship");
  });
});

/* ---------------------------------------------------------------------------
 * Candidate picker.
 * ------------------------------------------------------------------------- */

const candidateShip = (shipId: string, name: string, level: number): ApiFleetShip => ({
  shipId,
  name,
  hull: "CL",
  formationSide: "vanguard",
  rarity: "Super Rare",
  level,
  inDock: true,
  equippedCount: 0,
  portraits: [],
});

describe("candidate picker logic", () => {
  const compatible = [
    candidateShip(BELFAST, "Belfast", 100),
    candidateShip(AYANAMI, "Ayanami", 90),
  ];

  it("searches by English name", () => {
    expect(searchCandidates(compatible, "belfast").map((s) => s.shipId)).toEqual([BELFAST]);
  });

  it("searches by canonical ship id", () => {
    expect(searchCandidates(compatible, "30105").map((s) => s.shipId)).toEqual([AYANAMI]);
  });

  it("searches by alias when the catalog provides one", () => {
    const aliases = (id: string): readonly string[] => (id === BELFAST ? ["Bel"] : []);
    expect(searchCandidates(compatible, "Bel", aliases).map((s) => s.shipId)).toEqual([BELFAST]);
    // Without the catalog, the alias simply does not match — name/id still do.
    expect(searchCandidates(compatible, "Bel").map((s) => s.shipId)).toEqual([BELFAST]);
  });

  it("reuses the whitespace-insensitive matching verbatim", () => {
    expect(searchCandidates(compatible, "BEL   fast").map((s) => s.shipId)).toEqual([BELFAST]);
  });

  it("preserves the API's ordering and never reorders", () => {
    expect(searchCandidates(compatible, "").map((s) => s.shipId)).toEqual([BELFAST, AYANAMI]);
  });

  it("summarises who was excluded, concisely and factually", () => {
    const candidates = {
      fleetId: "f",
      position: { positionId: VAN_2, order: 5, side: "vanguard", isFlagship: false, label: "Vanguard — Middle" },
      compatible,
      alreadyUsed: [candidateShip("1", "A", 1), candidateShip("2", "B", 2)],
      incompatible: [1, 2, 3, 4].map((n) => ({
        ship: candidateShip(`x${n}`, `X${n}`, n),
        reasons: [{ reason: "vanguard-required", detail: "…" }],
      })),
    } satisfies ApiFleetCandidates;

    expect(excludedSummary(candidates)).toEqual([
      "2 ships already used in this fleet",
      "4 Dock ships incompatible with this position",
    ]);
  });

  it("says nothing when nothing was excluded, and singularises correctly", () => {
    const base = {
      fleetId: "f",
      position: { positionId: VAN_2, order: 5, side: "vanguard", isFlagship: false, label: "L" },
      compatible: [],
      alreadyUsed: [],
      incompatible: [],
    } satisfies ApiFleetCandidates;

    expect(excludedSummary(base)).toEqual([]);
    expect(
      excludedSummary({
        ...base,
        alreadyUsed: [candidateShip("1", "A", 1)],
        incompatible: [
          { ship: candidateShip("2", "B", 2), reasons: [{ reason: "r", detail: "d" }] },
        ],
      }),
    ).toEqual([
      "1 ship already used in this fleet",
      "1 Dock ship incompatible with this position",
    ]);
  });
});

/* ---------------------------------------------------------------------------
 * Needs attention, rename, delete-selection.
 * ------------------------------------------------------------------------- */

describe("needs-attention presentation", () => {
  it("lists position id, ship id and reasons, and hides nothing", () => {
    const lines = unresolvedLines([
      { positionId: MAIN_1, shipId: BELFAST, problems: ["main-fleet-required"] },
      { positionId: VAN_1, shipId: "99999999", problems: ["ship-not-found", "ship-not-in-dock"] },
    ]);
    expect(lines).toEqual([
      { positionId: MAIN_1, shipId: BELFAST, reasons: "main-fleet-required" },
      { positionId: VAN_1, shipId: "99999999", reasons: "ship-not-found, ship-not-in-dock" },
    ]);
  });

  it("falls back to 'unknown' rather than dropping a reasonless member", () => {
    expect(unresolvedLines([{ positionId: VAN_1, shipId: "1", problems: [] }])[0]!.reasons).toBe(
      "unknown",
    );
  });

  it("flags a fleet as needing attention only when members are unresolved", () => {
    const base = {
      fleetId: "f",
      name: "A",
      slots: [],
      unresolved: [],
      status: status(),
      createdAt: "t",
      updatedAt: "t",
    };
    expect(needsAttention(base)).toBe(false);
    expect(
      needsAttention({
        ...base,
        unresolved: [{ positionId: VAN_1, shipId: "1", problems: ["ship-not-in-dock"] }],
      }),
    ).toBe(true);
  });
});

describe("rename input", () => {
  it("trims, and rejects an empty or oversized name", () => {
    expect(validateFleetNameInput("  Main Push  ")).toEqual({ ok: true, name: "Main Push" });
    expect(validateFleetNameInput("   ").ok).toBe(false);
    expect(validateFleetNameInput("z".repeat(API_MAX_NAME + 1)).ok).toBe(false);
    expect(validateFleetNameInput("z".repeat(API_MAX_NAME)).ok).toBe(true);
  });

  it("keeps the browser's bound in step with the domain's", () => {
    // The browser may not import src/account, so the constant is declared twice.
    // It must never drift.
    expect(API_MAX_NAME).toBe(DOMAIN_MAX_NAME);
  });
});

describe("selection after delete", () => {
  it("selects the next fleet, then the previous, then the empty state", () => {
    expect(selectionAfterDelete(["a", "b", "c"], "a")).toBe("b");
    expect(selectionAfterDelete(["a", "b", "c"], "b")).toBe("c");
    expect(selectionAfterDelete(["a", "b", "c"], "c")).toBe("b"); // last -> previous
    expect(selectionAfterDelete(["a"], "a")).toBeNull(); // -> empty state
  });
});

/* ---------------------------------------------------------------------------
 * The client against the real API.
 * ------------------------------------------------------------------------- */

describe("fleet API client against the real routes", () => {
  it("shows the empty state when no fleets exist", async () => {
    const { fleets } = await fetchFleets();
    expect(fleets).toEqual([]);
  });

  it("creates a fleet and returns it, so the UI can select it", async () => {
    await seedDock();
    const { fleet } = await createFleet({});
    expect(fleet.name).toBe("Fleet 1");
    expect(fleet.fleetId).toBeTruthy();

    // It is immediately listed, with its structural summary.
    const { fleets } = await fetchFleets();
    expect(fleets).toHaveLength(1);
    expect(statusLabel(fleets[0]!.status.status)).toBe("Empty");
    expect(filledLabel(fleets[0]!.status)).toBe("0/6");
  });

  it("returns six positions in canonical order, with the flagship marked", async () => {
    await seedDock();
    const { fleet } = await createFleet({});
    const groups = positionGroups(fleet.slots);

    expect(fleet.slots).toHaveLength(6);
    expect(groups.map((g) => g.title)).toEqual(["Main Fleet", "Vanguard"]);
    expect(fleet.slots.filter((s) => s.position.isFlagship)).toHaveLength(1);
    expect(fleet.slots.every((s) => s.ship === null)).toBe(true);
  });

  it("offers only compatible candidates, and reports the rest as counts", async () => {
    await seedDock();
    const { fleet } = await createFleet({});
    await assignShip(fleet.fleetId, VAN_1, { shipId: BELFAST });

    const candidates = await fetchCandidates(fleet.fleetId, VAN_2);
    // Selectable: only the API's compatible list.
    expect(candidates.compatible.map((s) => s.shipId)).toEqual([AYANAMI]);
    expect(candidates.alreadyUsed.map((s) => s.shipId)).toEqual([BELFAST]);
    // Submarines and main-fleet ships are present but NOT selectable.
    const bad = candidates.incompatible.map((i) => i.ship.shipId);
    expect(bad).toContain(U81);
    expect(bad).toContain(WARSPITE);

    expect(excludedSummary(candidates)).toEqual([
      "1 ship already used in this fleet",
      "3 Dock ships incompatible with this position",
    ]);
  });

  it("assignment refreshes the fleet detail it returns", async () => {
    await seedDock();
    const { fleet } = await createFleet({});
    const after = (await assignShip(fleet.fleetId, FLAGSHIP, { shipId: ENTERPRISE })).fleet;

    const flagship = after.slots.find((s) => s.position.isFlagship)!;
    expect(flagship.ship!.shipId).toBe(ENTERPRISE);
    expect(flagship.ship!.name).toBe("Enterprise");
    expect(flagship.ship!.level).toBe(120);
    expect(after.status.flagshipPresent).toBe(true);
    expect(filledLabel(after.status)).toBe("1/6");
  });

  it("surfaces the server's rejection code, and does not re-derive the rule", async () => {
    await seedDock();
    const { fleet } = await createFleet({});
    // A vanguard ship in a main position — the SERVER decides this, not the UI.
    await expect(assignShip(fleet.fleetId, MAIN_1, { shipId: BELFAST })).rejects.toBeInstanceOf(
      ApiError,
    );
    try {
      await assignShip(fleet.fleetId, VAN_1, { shipId: U81 });
      expect.unreachable();
    } catch (err) {
      expect((err as ApiError).code).toBe("submarine-not-supported");
    }
  });

  it("remove clears exactly one position", async () => {
    await seedDock();
    const { fleet } = await createFleet({});
    await assignShip(fleet.fleetId, VAN_1, { shipId: BELFAST });
    await assignShip(fleet.fleetId, VAN_2, { shipId: AYANAMI });

    const after = (await removeShip(fleet.fleetId, VAN_1)).fleet;
    const at = (p: string) => after.slots.find((s) => s.position.positionId === p)!.ship;
    expect(at(VAN_1)).toBeNull();
    expect(at(VAN_2)!.shipId).toBe(AYANAMI);
    expect(filledLabel(after.status)).toBe("1/6");
  });

  it("renames a fleet, and reports the server's error on a bad name", async () => {
    await seedDock();
    const { fleet } = await createFleet({});
    const renamed = (await renameFleet(fleet.fleetId, { name: "Main Push" })).fleet;
    expect(renamed.name).toBe("Main Push");
    expect(renamed.fleetId).toBe(fleet.fleetId);

    try {
      await renameFleet(fleet.fleetId, { name: "   " });
      expect.unreachable();
    } catch (err) {
      expect((err as ApiError).code).toBe("invalid-fleet-name");
    }
    // The fleet is untouched by the failed rename.
    expect((await fetchFleet(fleet.fleetId)).fleet.name).toBe("Main Push");
  });

  it("deletes only the selected fleet and returns the remaining list", async () => {
    await seedDock();
    const a = (await createFleet({ name: "A" })).fleet;
    const b = (await createFleet({ name: "B" })).fleet;
    await assignShip(b.fleetId, VAN_1, { shipId: BELFAST });

    const { fleets } = await deleteFleet(a.fleetId);
    expect(fleets.map((f) => f.name)).toEqual(["B"]);
    expect((await fetchFleet(b.fleetId)).fleet.slots.find((s) => s.position.positionId === VAN_1)!
      .ship!.shipId).toBe(BELFAST);
  });

  it("reloads persisted fleets on a fresh client, as a page refresh would", async () => {
    await seedDock();
    const { fleet } = await createFleet({ name: "Persisted" });
    await assignShip(fleet.fleetId, MAIN_1, { shipId: WARSPITE });

    const { fleets } = await fetchFleets();
    expect(fleets.map((f) => f.name)).toEqual(["Persisted"]);
    const reloaded = (await fetchFleet(fleet.fleetId)).fleet;
    expect(reloaded.slots.find((s) => s.position.positionId === MAIN_1)!.ship!.shipId).toBe(
      WARSPITE,
    );
  });

  it("surfaces needs-attention data from the server", async () => {
    await seedDock();
    const { fleet } = await createFleet({});
    await assignShip(fleet.fleetId, VAN_1, { shipId: BELFAST });

    // Strip Belfast from the Dock behind the fleet's back, exactly as a stale
    // account file would look.
    const path = process.env[ACCOUNT_PATH_ENV_VAR]!;
    const doc = JSON.parse(await readFile(path, "utf8")) as { ships: { shipId: string }[] };
    doc.ships = doc.ships.filter((s) => s.shipId !== BELFAST);
    await (await import("node:fs/promises")).writeFile(path, JSON.stringify(doc), "utf8");

    const after = (await fetchFleet(fleet.fleetId)).fleet;
    expect(needsAttention(after)).toBe(true);
    expect(statusLabel(after.status.status)).toBe("Needs attention");
    const lines = unresolvedLines(after.unresolved);
    expect(lines[0]!.shipId).toBe(BELFAST);
    expect(lines[0]!.reasons).toContain("ship-not-in-dock");
  });
});

/* ---------------------------------------------------------------------------
 * Isolation and bundle boundaries.
 * ------------------------------------------------------------------------- */

describe("isolation and boundaries", () => {
  it("keeps a fleet API failure inside the Fleets view", async () => {
    // The catalogs are loaded by modules that never import ANY account client.
    for (const file of ["web/src/lib/catalog.ts", "web/src/lib/equipment-catalog.ts"]) {
      const source = await readFile(resolve(projectRoot, file), "utf8");
      expect(source, `${file} must not import a fleet client`).not.toMatch(/fleet-api/);
    }
    // And the Fleets view renders its own error state rather than throwing upward.
    const view = await readFile(resolve(projectRoot, "web/src/components/FleetsView.tsx"), "utf8");
    expect(view).toMatch(/status:\s*"error"/);
    expect(view).toContain('role="alert"');
  });

  it("brings no Node filesystem module into the browser bundle", async () => {
    for (const file of [
      "web/src/lib/fleet-api.ts",
      "web/src/lib/fleet-ui.ts",
      "web/src/lib/request.ts",
      "web/src/lib/views.ts",
      "web/src/components/FleetsView.tsx",
      "web/src/components/FleetShipPicker.tsx",
    ]) {
      const source = await readFile(resolve(projectRoot, file), "utf8");
      expect(source, `${file} must not import node builtins`).not.toMatch(
        /from\s+["']node:|require\(["']node:|from\s+["'](fs|path|os|crypto)["']/,
      );
      // Account rules and storage stay server-side.
      expect(source, `${file} must not import src/account`).not.toMatch(
        /from\s+["'].*src\/account\//,
      );
      expect(source, `${file} must not import the API handlers`).not.toMatch(
        /web-api\/(handlers|plugin)/,
      );
    }
  });

  it("does not re-derive formation rules in the browser", async () => {
    for (const file of [
      "web/src/lib/fleet-ui.ts",
      "web/src/components/FleetsView.tsx",
      "web/src/components/FleetShipPicker.tsx",
    ]) {
      const source = await readFile(resolve(projectRoot, file), "utf8");
      // Eligibility is never decided client-side.
      expect(source, `${file} must not import the formation domain`).not.toMatch(/fleet\/formation/);
      expect(source, `${file} must not test formation sides itself`).not.toMatch(
        /formationSide\s*===\s*["'](main|vanguard|submarine)["']/,
      );
    }
  });
});
