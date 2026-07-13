import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccountApi, statusForError } from "../../src/web-api/handlers.ts";
import {
  ApiAdvisorFleetDetailResponse,
  ApiAdvisorFleetListResponse,
  ApiEquipmentDetailResponse,
  ApiFleetDetailResponse,
} from "../../src/web-api/schemas.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ACCOUNT_PATH_ENV_VAR = "AZUR_LANE_ACCOUNT_PATH";

const ENTERPRISE = "10706"; // CV -> main
const WARSPITE = "20502"; // BB -> main
const BELFAST = "20212"; // CL -> vanguard
const LAFFEY = "10117"; // DD -> vanguard
const CL_GUN = "12000";

let dir: string;
let accountPath: string;
let previousEnv: string | undefined;

// Temporary account path only. The real .local/account.json is never touched.
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "azur-advisor-"));
  accountPath = join(dir, "account.json");
  previousEnv = process.env[ACCOUNT_PATH_ENV_VAR];
  process.env[ACCOUNT_PATH_ENV_VAR] = accountPath;
});

afterEach(async () => {
  if (previousEnv === undefined) delete process.env[ACCOUNT_PATH_ENV_VAR];
  else process.env[ACCOUNT_PATH_ENV_VAR] = previousEnv;
  await rm(dir, { recursive: true, force: true });
});

const api = (): AccountApi => new AccountApi(projectRoot);

const advisorFleets = async () =>
  ApiAdvisorFleetListResponse.parse((await api().advisorFleets()).body).fleets;

const advisorFleet = async (fleetId: string) =>
  ApiAdvisorFleetDetailResponse.parse((await api().advisorFleet(fleetId)).body).advisor;

async function seed(): Promise<string> {
  for (const [id, level] of [
    [ENTERPRISE, 120],
    [WARSPITE, 100],
    [BELFAST, 90],
    [LAFFEY, 80],
  ] as const) {
    await api().saveProgress(id, { level, skills: [], observedAt: "2026-07-13" });
  }
  // One equipped copy, so a loadout score is non-zero somewhere.
  await api().addEquipmentCopies(CL_GUN, { enhancement: 3 });
  const copies = ApiEquipmentDetailResponse.parse(
    (await api().equipmentDetail(CL_GUN)).body,
  ).equipment.copies;
  await api().assignEquipment(BELFAST, "slot-1", { copyId: copies[0]!.copyId });

  const fleetId = ApiFleetDetailResponse.parse((await api().createFleet({ name: "Push" })).body)
    .fleet.fleetId;
  await api().assignShipToPosition(fleetId, "main-flagship", { shipId: ENTERPRISE });
  await api().assignShipToPosition(fleetId, "vanguard-lead", { shipId: BELFAST });
  return fleetId;
}

describe("advisor API", () => {
  it("returns an empty list when no account file exists — not an error", async () => {
    expect(await advisorFleets()).toEqual([]);
  });

  it("returns a useful analysis of a saved fleet", async () => {
    const fleetId = await seed();
    const analysis = await advisorFleet(fleetId);

    expect(analysis.fleetId).toBe(fleetId);
    expect(analysis.name).toBe("Push");
    expect(analysis.status).toBe("incomplete");
    expect(analysis.filledPositions).toBe(2);
    expect(analysis.missingPositions).toHaveLength(4);
    expect(analysis.positionAnalyses).toHaveLength(6);
    // The assumptions are stated, never hidden inside the score.
    expect(analysis.assumptions.length).toBeGreaterThan(0);

    const flagship = analysis.positionAnalyses.find((p) => p.positionId === "main-flagship")!;
    expect(flagship.assigned!.shipId).toBe(ENTERPRISE);
    expect(flagship.assigned!.explanation.length).toBeGreaterThan(0);
    expect(flagship.assigned!.scoreBreakdown.totalScore).toBe(flagship.assigned!.totalScore);
    expect(["high", "medium", "low", "unknown"]).toContain(flagship.assigned!.confidence);

    // An empty position is called out AND offered a candidate from the Dock.
    const empty = analysis.positionAnalyses.find((p) => p.positionId === "vanguard-middle")!;
    expect(empty.assigned).toBeNull();
    expect(empty.warnings.map((w) => w.code)).toContain("fleet-incomplete");
    const offered = [
      ...(empty.primaryCandidate === null ? [] : [empty.primaryCandidate]),
      ...empty.alternativeCandidates,
    ].map((c) => c.shipId);
    expect(offered).toContain(LAFFEY);
    // Belfast already stands in this fleet, so she is not offered again.
    expect(offered).not.toContain(BELFAST);

    // Stats are NOT level-projected, and the API says so rather than implying it.
    expect(empty.primaryCandidate!.statBasis).toBe("limit-break-stage");
    expect(empty.primaryCandidate!.warnings.map((w) => w.code)).toContain(
      "level-stat-projection-unavailable",
    );

    // No ship is the primary recommendation for two positions.
    const primaries = analysis.positionAnalyses
      .map((p) => p.primaryCandidate?.shipId)
      .filter((id): id is string => id !== undefined);
    expect(new Set(primaries).size).toBe(primaries.length);

    // Belfast's equipped slot shows up as loadout readiness.
    const vanguard = analysis.positionAnalyses.find((p) => p.positionId === "vanguard-lead")!;
    expect(vanguard.assigned!.loadoutSummary.equippedSlots).toBe(1);
    expect(vanguard.assigned!.scoreBreakdown.loadoutScore).toBeGreaterThan(0);
  });

  it("lists every saved fleet", async () => {
    await seed();
    const fleets = await advisorFleets();
    expect(fleets).toHaveLength(1);
    expect(fleets[0]!.positionAnalyses).toHaveLength(6);
  });

  it("404s for a fleet that does not exist", async () => {
    await seed();
    await expect(api().advisorFleet("nope")).rejects.toMatchObject({ code: "fleet-not-found" });
    expect(statusForError("fleet-not-found")).toBe(404);
  });

  it("is READ-ONLY: analyzing changes nothing on disk", async () => {
    const fleetId = await seed();
    const before = await readFile(accountPath, "utf8");

    await advisorFleets();
    await advisorFleet(fleetId);
    await advisorFleets();

    const after = await readFile(accountPath, "utf8");
    // Byte-identical: the advisor read the account and wrote nothing back.
    expect(after).toBe(before);
  });

  it("does not CREATE an account file just because the advisor was opened", async () => {
    // A missing account is a normal empty response — and it must stay missing.
    expect(await advisorFleets()).toEqual([]);
    await expect(readFile(accountPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});
