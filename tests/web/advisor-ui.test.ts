import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type {
  ApiAdvisorCandidate,
  ApiAdvisorFleet,
  ApiAdvisorPosition,
} from "../../src/web-api/schemas.ts";
import {
  candidateHeading,
  CONFIDENCE_LABEL,
  emptyPositions,
  fleetSummaryLine,
  loadoutLabel,
  positionLabel,
  scoreRows,
  underbuiltPositions,
} from "../../web/src/lib/advisor-ui.ts";
import { VIEWS, viewContext, viewHasHeaderSearch } from "../../web/src/lib/views.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const candidate = (over: Partial<ApiAdvisorCandidate> = {}): ApiAdvisorCandidate => ({
  shipId: "10706",
  name: "Enterprise",
  hullType: "cv",
  formationSide: "main",
  level: 120,
  retrofitMode: "none",
  limitBreakStage: "lb3",
  statBasis: "limit-break-stage",
  loadoutSummary: { equippedSlots: 5, totalSlots: 5, enhancements: [10, 10, 10, 6, 6] },
  scoreBreakdown: {
    compatibilityScore: 100,
    levelScore: 100,
    appliedStatScore: 65.4,
    loadoutScore: 100,
    selfBuffScore: 20,
    supportBuffScore: 0,
    receivedBuffScore: 0,
    coverageConfidence: "medium",
    totalScore: 72,
  },
  totalScore: 72,
  confidence: "medium",
  explanation: ["compatible main fleet CV", "5/5 equipment slots filled"],
  warnings: [{ code: "progression-assumed", message: "assumed max LB, no retrofit" }],
  ...over,
});

const position = (over: Partial<ApiAdvisorPosition> = {}): ApiAdvisorPosition => ({
  positionId: "main-flagship",
  side: "main",
  isFlagship: true,
  assigned: null,
  primaryCandidate: null,
  alternativeCandidates: [],
  warnings: [],
  ...over,
});

const fleet = (over: Partial<ApiAdvisorFleet> = {}): ApiAdvisorFleet => ({
  fleetId: "f1",
  name: "Push",
  status: "incomplete",
  filledPositions: 2,
  missingPositions: ["main-wing-1", "vanguard-rear"],
  unresolvedMembers: [],
  positionAnalyses: [],
  fleetWarnings: [],
  assumptions: ["assumed max LB"],
  ...over,
});

describe("advisor UI — navigation", () => {
  it("renders four top-level tabs, with Advisor last", () => {
    expect(VIEWS.map((v) => v.id)).toEqual(["ships", "equipment", "fleets", "advisor"]);
    expect(VIEWS.map((v) => v.label)).toEqual(["Ships", "Equipment", "Fleets", "Advisor"]);
    expect(viewContext("advisor")).toBe("Advisor");
  });

  it("hides the catalog search on Advisor — there is nothing to search", () => {
    expect(viewHasHeaderSearch("advisor")).toBe(false);
    // The existing tabs are untouched.
    expect(viewHasHeaderSearch("ships")).toBe(true);
    expect(viewHasHeaderSearch("equipment")).toBe(true);
    expect(viewHasHeaderSearch("fleets")).toBe(false);
  });
});

describe("advisor UI — wording", () => {
  it('never says "best" — a v0 heuristic must not claim to be one', () => {
    const recommended = candidateHeading(candidate(), false);
    const alternative = candidateHeading(candidate(), true);
    expect(recommended).toBe("Recommended candidate: Enterprise");
    expect(alternative).toBe("Higher-scoring candidate: Enterprise");
    for (const text of [recommended, alternative]) {
      expect(text.toLowerCase()).not.toContain("best");
      expect(text.toLowerCase()).not.toContain("optimal");
    }
  });

  it("labels every confidence level, including unknown", () => {
    expect(CONFIDENCE_LABEL.high).toBe("High confidence");
    expect(CONFIDENCE_LABEL.medium).toBe("Medium confidence");
    expect(CONFIDENCE_LABEL.low).toBe("Low confidence");
    expect(CONFIDENCE_LABEL.unknown).toBe("Confidence unknown");
  });

  it("labels a position, marking the flagship", () => {
    expect(positionLabel(position())).toBe("Main Flagship (flagship)");
    expect(positionLabel(position({ positionId: "vanguard-lead", isFlagship: false }))).toBe(
      "Vanguard Lead",
    );
  });
});

describe("advisor UI — summaries", () => {
  it("shows the score in named parts, never one opaque number", () => {
    const rows = scoreRows(candidate().scoreBreakdown);
    const labels = rows.map((r) => r.label);
    expect(labels).toContain("Applied stats");
    expect(labels).toContain("Level");
    expect(labels).toContain("Loadout readiness");
    expect(labels).toContain("Self buffs");
    expect(labels).toContain("Support buffs");
    expect(labels).toContain("Received buffs");
    expect(rows.every((r) => Number.isFinite(r.value))).toBe(true);
  });

  it("summarizes loadout readiness and fleet completeness", () => {
    expect(loadoutLabel(candidate())).toBe("5/5 slots equipped");
    expect(
      loadoutLabel(
        candidate({ loadoutSummary: { equippedSlots: 2, totalSlots: 5, enhancements: [3, 0] } }),
      ),
    ).toBe("2/5 slots equipped");

    expect(fleetSummaryLine(fleet())).toBe("2/6 positions filled — 2 need a ship");
    expect(fleetSummaryLine(fleet({ missingPositions: [], filledPositions: 6 }))).toBe(
      "All 6 positions filled",
    );
  });

  it("finds the empty positions and the underbuilt assigned ships", () => {
    const f = fleet({
      positionAnalyses: [
        position({ positionId: "main-wing-1", assigned: null }),
        position({
          positionId: "main-flagship",
          assigned: candidate(),
          warnings: [{ code: "underbuilt", message: "Enterprise looks underbuilt" }],
        }),
        position({ positionId: "main-wing-2", assigned: candidate(), warnings: [] }),
      ],
    });
    expect(emptyPositions(f).map((p) => p.positionId)).toEqual(["main-wing-1"]);
    expect(underbuiltPositions(f).map((p) => p.positionId)).toEqual(["main-flagship"]);
  });
});

describe("advisor UI — boundaries", () => {
  it("keeps the browser client free of node and account imports", async () => {
    for (const rel of ["web/src/lib/advisor-api.ts", "web/src/lib/advisor-ui.ts"]) {
      const source = await readFile(resolve(projectRoot, rel), "utf8");
      expect(source).not.toContain("node:");
      expect(source).not.toContain("src/account/");
    }
  });

  it("is read-only: the advisor client issues no write request", async () => {
    const source = await readFile(resolve(projectRoot, "web/src/lib/advisor-api.ts"), "utf8");
    // `request()` only sends a non-GET when given a `method`. Matching on the
    // call shape rather than the bare word, so prose in a comment cannot pass or
    // fail this.
    for (const verb of ["POST", "PATCH", "DELETE", "PUT"]) {
      expect(source).not.toMatch(new RegExp(`method:\\s*["']${verb}["']`));
    }
    expect(source).not.toContain("method:");
  });

  it("shows the level-projection limitation instead of implying level-adjusted stats", async () => {
    const view = await readFile(
      resolve(projectRoot, "web/src/components/AdvisorView.tsx"),
      "utf8",
    );
    expect(view).toContain("not adjusted for level");
    expect(view).toContain("readiness signal");
    // And it says the primaries are unique + greedy, not optimal.
    expect(view).toContain("different");
  });

  it("renders a single primary recommendation, not a candidate list", async () => {
    const view = await readFile(
      resolve(projectRoot, "web/src/components/AdvisorView.tsx"),
      "utf8",
    );
    expect(view).toContain("position.primaryCandidate");
    expect(view).toContain("position.alternativeCandidates");
    expect(view).toContain("Recommended for this position");
    // The old shape is gone, so the same ship cannot be shown as the main
    // recommendation for several slots.
    expect(view).not.toContain("position.candidates");
  });

  it("renders the advisor summary, breakdown, explanations and confidence", async () => {
    const view = await readFile(
      resolve(projectRoot, "web/src/components/AdvisorView.tsx"),
      "utf8",
    );
    // The four things a recommendation is worthless without.
    expect(view).toContain("scoreRows");
    expect(view).toContain("candidate.explanation");
    expect(view).toContain("CONFIDENCE_LABEL");
    expect(view).toContain("fleet.assumptions");
    // Incomplete positions are called out.
    expect(view).toContain("This position is empty and needs a ship.");
    // And it says what it is, in the UI itself.
    expect(view).toContain("not an optimizer");
  });

  it("lays out in a single column, so 375px cannot overflow horizontally", async () => {
    const css = await readFile(resolve(projectRoot, "web/src/styles.css"), "utf8");
    const advisor = css.slice(css.indexOf(".advisor {"));
    expect(advisor).toContain("flex-direction: column");
    expect(advisor).toContain("max-width: 100%");
    // Long ship names and warning text must wrap rather than push the card wide.
    expect(advisor).toContain("overflow-wrap: anywhere");
    // No fixed pixel widths that could exceed a 375px viewport.
    expect(advisor).not.toMatch(/width:\s*\d{3,}px/);
  });
});
