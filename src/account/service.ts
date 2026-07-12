import { toIsoTimestamp } from "./dates.ts";
import { AccountError } from "./errors.ts";
import type {
  MasterData,
  MasterEquipmentView,
  MasterShipSlot,
  MasterShipView,
} from "./master.ts";
import { evaluateAssignment, type CompatibilityResult } from "./compatibility.ts";
import {
  evaluatePlacement,
  getSurfacePosition,
  SURFACE_POSITIONS,
  type FleetPosition,
  type PlacementReasonCode,
} from "../fleet/formation.ts";
import {
  activeSession,
  emptyAccount,
  skillField,
  MAX_FLEET_NAME_LENGTH,
  type AccountDocument,
  type DockShip,
  type EquipmentAssignment,
  type EquipmentCopy,
  type FieldChange,
  type FleetMember,
  type HistoryEntry,
  type ReviewedShip,
  type ReviewOutcome,
  type ReviewSession,
  type SavedFleet,
  type SkillProgress,
} from "./schemas.ts";
import type { AccountStorage } from "./storage.ts";

export interface AccountServiceDeps {
  readonly storage: AccountStorage;
  readonly master: MasterData;
  /** Injected so tests are deterministic. */
  readonly now: () => Date;
  readonly newId: () => string;
}

/** What the user observed in-game, as entered. */
export interface ObservedProgress {
  readonly level: number | null;
  readonly skills: readonly SkillProgress[];
  readonly observedAt: Date;
}

export interface ChangeResult {
  readonly changed: boolean;
  readonly changes: readonly FieldChange[];
  readonly entry: DockShip;
  /** The session this operation was recorded against, if one was active. */
  readonly sessionId: string | null;
}

/** Derived view of a session — nothing here is persisted. */
export interface ReviewSessionSummary {
  readonly session: ReviewSession;
  readonly snapshotCount: number;
  readonly reviewedCount: number;
  readonly changedCount: number;
  readonly confirmedCount: number;
  readonly addedDuringSessionCount: number;
  /** Snapshot ships that were never reviewed in this session. */
  readonly pendingShipIds: readonly string[];
  readonly complete: boolean;
}

/** One slot of a ship, plus whatever is in it. Display data resolves from master. */
export interface LoadoutSlot {
  readonly slot: MasterShipSlot;
  readonly assignment: EquipmentAssignment | null;
  readonly copy: EquipmentCopy | null;
  /** Null when the copy's equipment no longer resolves in master data. */
  readonly equipment: MasterEquipmentView | null;
}

export interface ShipLoadout {
  readonly ship: MasterShipView;
  readonly slots: readonly LoadoutSlot[];
  /**
   * Stored assignments for this ship that no longer point at anything real —
   * a removed slot, a missing copy, unresolved equipment. PRESERVED, never
   * deleted or silently repaired.
   */
  readonly unresolved: readonly UnresolvedAssignment[];
}

export interface UnresolvedAssignment {
  readonly assignment: EquipmentAssignment;
  readonly problems: readonly string[];
}

/** Owned copies for one slot, partitioned. Reasons are preserved, never collapsed. */
export interface SlotCandidates {
  readonly compatible: readonly EquipmentCopy[];
  readonly assignedElsewhere: readonly EquipmentCopy[];
  readonly incompatible: readonly { copy: EquipmentCopy; result: CompatibilityResult }[];
}

/* ---------------------------------------------------------------------------
 * Saved fleets.
 * ------------------------------------------------------------------------- */

/**
 * Why a Dock ship cannot stand in a fleet position.
 *
 * A strict SUPERSET of the formation domain's own codes: those come straight
 * from `evaluatePlacement` and keep their exact meaning, and the three added
 * here are the rules that need the ACCOUNT rather than the formation rules.
 */
export type FleetPlacementReasonCode =
  | PlacementReasonCode
  | "ship-not-in-dock"
  | "ship-already-in-fleet"
  | "position-occupied";

export interface FleetPlacementIssue {
  readonly reason: FleetPlacementReasonCode;
  /** Human-readable, resolved from CURRENT master data. Never stored. */
  readonly detail: string;
}

/** One canonical position of a saved fleet, plus whoever stands in it. */
export interface FleetSlot {
  readonly position: FleetPosition;
  /** Null when nobody is assigned here. */
  readonly shipId: string | null;
  /** Null when the slot is empty OR the ship no longer resolves in master data. */
  readonly ship: MasterShipView | null;
  /** Null when the slot is empty OR the ship is no longer in the Dock. */
  readonly dock: DockShip | null;
  /** How many equipment copies are equipped on this ship right now. */
  readonly equippedCount: number;
}

/**
 * A stored member that no longer makes sense. PRESERVED, never deleted, moved
 * or repaired — the user's record of intent survives a master-data refresh or a
 * ship leaving the Dock.
 */
export interface UnresolvedFleetMember {
  readonly member: FleetMember;
  /** Structured codes, e.g. ship-not-found, ship-not-in-dock, position-not-found. */
  readonly problems: readonly string[];
}

/** Purely structural. Nothing here is a judgement about how GOOD a fleet is. */
export type FleetStatusCode = "empty" | "incomplete" | "complete" | "needs-attention";

export interface FleetStatus {
  readonly filledPositions: number;
  readonly emptyPositions: number;
  readonly mainCount: number;
  readonly vanguardCount: number;
  readonly flagshipPresent: boolean;
  /** All six canonical positions hold a member. */
  readonly complete: boolean;
  /** No stored member is unresolved. */
  readonly valid: boolean;
  readonly unresolvedCount: number;
  readonly status: FleetStatusCode;
}

export interface FleetView {
  readonly fleet: SavedFleet;
  /** All six canonical positions, in deterministic order. */
  readonly slots: readonly FleetSlot[];
  readonly unresolved: readonly UnresolvedFleetMember[];
  readonly status: FleetStatus;
}

/** One Dock ship offered for a fleet position, resolved from CURRENT data. */
export interface FleetCandidate {
  readonly shipId: string;
  readonly ship: MasterShipView;
  readonly dock: DockShip;
  readonly equippedCount: number;
}

/** Dock ships for a position, partitioned. Reasons are preserved, never collapsed. */
export interface FleetCandidates {
  readonly position: FleetPosition;
  readonly compatible: readonly FleetCandidate[];
  /** Eligible, but already standing somewhere else in THIS fleet. */
  readonly alreadyUsed: readonly FleetCandidate[];
  readonly incompatible: readonly {
    readonly candidate: FleetCandidate;
    readonly reasons: readonly FleetPlacementIssue[];
  }[];
}

export interface FleetPlacementResult {
  readonly ok: boolean;
  readonly reasons: readonly FleetPlacementIssue[];
}

export class AccountService {
  readonly #storage: AccountStorage;
  readonly #master: MasterData;
  readonly #now: () => Date;
  readonly #newId: () => string;

  constructor(deps: AccountServiceDeps) {
    this.#storage = deps.storage;
    this.#master = deps.master;
    this.#now = deps.now;
    this.#newId = deps.newId;
  }

  get location(): string {
    return this.#storage.location;
  }

  /** Creates an empty account. Never overwrites an existing one. */
  async init(): Promise<{ created: boolean; location: string }> {
    if (await this.#storage.exists()) {
      return { created: false, location: this.#storage.location };
    }
    await this.#storage.save(emptyAccount(toIsoTimestamp(this.#now())));
    return { created: true, location: this.#storage.location };
  }

  async load(): Promise<AccountDocument> {
    return this.#storage.load();
  }

  async list(): Promise<readonly DockShip[]> {
    const doc = await this.#storage.load();
    return doc.ships;
  }

  async get(shipId: string): Promise<DockShip | null> {
    const doc = await this.#storage.load();
    return doc.ships.find((s) => s.shipId === shipId) ?? null;
  }

  /**
   * Resolve a user query to exactly one canonical master ship.
   * Zero matches and ambiguous matches are hard errors — we never guess.
   */
  resolveShip(query: string): MasterShipView {
    const matches = this.#master.searchShips(query);
    if (matches.length === 0) {
      throw new AccountError("ship-not-found", `no master ship matches "${query}".`);
    }
    if (matches.length > 1) {
      const candidates = matches
        .map((m) => `  ${m.id}  ${m.name} (${m.rarity}, ${m.hullType})`)
        .join("\n");
      throw new AccountError(
        "ambiguous-ship",
        `"${query}" matches ${matches.length} ships. Re-run with a canonical id:\n${candidates}`,
      );
    }
    return matches[0]!;
  }

  // ---------- review sessions ----------

  async getActiveReview(): Promise<ReviewSession | null> {
    const doc = await this.#storage.load();
    return activeSession(doc);
  }

  async listReviews(): Promise<readonly ReviewSession[]> {
    const doc = await this.#storage.load();
    return doc.reviews;
  }

  /**
   * Begin one manual pass through the Dock. Only one session may be active;
   * the snapshot freezes the checklist of ships to visit.
   */
  async startReview(): Promise<ReviewSession> {
    const doc = await this.#storage.load();
    const existing = activeSession(doc);
    if (existing !== null) {
      throw new AccountError(
        "review-already-active",
        `a review session is already active (${existing.sessionId}, started ${existing.startedAt}). ` +
          `Inspect it with \`npm run account -- review status\`, or close it with \`npm run account -- review finish\`.`,
      );
    }

    const session: ReviewSession = {
      sessionId: this.#newId(),
      status: "active",
      startedAt: toIsoTimestamp(this.#now()),
      finishedAt: null,
      snapshotShipIds: [...doc.ships.map((s) => s.shipId)].sort((a, b) => a.localeCompare(b)),
      reviewed: [],
    };

    await this.#persist({ ...doc, reviews: [...doc.reviews, session] });
    return session;
  }

  /**
   * Close the active session. Unreviewed ships are reported, never touched:
   * finishing must not confirm or modify anything.
   */
  async finishReview(): Promise<ReviewSessionSummary> {
    const doc = await this.#storage.load();
    const active = this.#requireActiveReview(doc);

    const finished: ReviewSession = {
      ...active,
      status: "finished",
      finishedAt: toIsoTimestamp(this.#now()),
    };

    await this.#persist({
      ...doc,
      reviews: doc.reviews.map((r) => (r.sessionId === active.sessionId ? finished : r)),
    });
    return summarizeReview(finished);
  }

  async reviewStatus(): Promise<ReviewSessionSummary> {
    const doc = await this.#storage.load();
    return summarizeReview(this.#requireActiveReview(doc));
  }

  #requireActiveReview(doc: AccountDocument): ReviewSession {
    const active = activeSession(doc);
    if (active === null) {
      throw new AccountError(
        "no-active-review",
        `no review session is active. Start one with \`npm run account -- review start\`.`,
      );
    }
    return active;
  }

  // ---------- dock operations ----------

  async addShip(shipId: string, progress: ObservedProgress): Promise<ChangeResult> {
    const doc = await this.#storage.load();
    const ship = this.#requireMasterShip(shipId);

    if (doc.ships.some((s) => s.shipId === shipId)) {
      throw new AccountError(
        "ship-already-in-dock",
        `${ship.name} (${shipId}) is already in your Dock. Use \`edit\` to change values or \`confirm\` to reconfirm them.`,
      );
    }

    validateProgress(ship, progress);

    const session = activeSession(doc);
    const nowIso = toIsoTimestamp(this.#now());
    const observedIso = toIsoTimestamp(progress.observedAt);
    const skills = sortSkills(progress.skills);

    // The "added" entry records the initial values as changes from nothing.
    const changes: FieldChange[] = [];
    if (progress.level !== null) changes.push({ field: "level", from: null, to: progress.level });
    for (const s of skills) {
      changes.push({ field: skillField(s.skillId), from: null, to: s.level });
    }

    const entry: DockShip = {
      recordId: this.#newId(),
      shipId,
      level: progress.level,
      skills,
      addedAt: nowIso,
      observedAt: observedIso,
      recordedAt: nowIso,
      lastConfirmedAt: null,
      history: [
        this.#historyEntry({
          kind: "added",
          observedAt: observedIso,
          recordedAt: nowIso,
          changes,
          session,
        }),
      ],
    };

    // Adding a ship records values, so it counts as `changed` for the session.
    await this.#persist(
      withReview(
        { ...doc, ships: [...doc.ships, entry] },
        session,
        shipId,
        "changed",
        nowIso,
      ),
    );
    return { changed: true, changes, entry, sessionId: session?.sessionId ?? null };
  }

  /**
   * Record newly observed values. If nothing actually changed, NOTHING is
   * written — no history entry, and the ship is NOT marked reviewed. The caller
   * should tell the user to use `confirm` rather than fabricating an update.
   */
  async updateShip(shipId: string, progress: ObservedProgress): Promise<ChangeResult> {
    const doc = await this.#storage.load();
    const existing = this.#requireDockShip(doc, shipId);
    const ship = this.#requireMasterShip(shipId);

    validateProgress(ship, progress);

    const skills = sortSkills(progress.skills);
    const changes = diffProgress(existing, { level: progress.level, skills });

    if (changes.length === 0) {
      return { changed: false, changes: [], entry: existing, sessionId: null };
    }

    const session = activeSession(doc);
    const nowIso = toIsoTimestamp(this.#now());
    const observedIso = toIsoTimestamp(progress.observedAt);

    const updated: DockShip = {
      ...existing,
      level: progress.level,
      skills,
      observedAt: observedIso,
      recordedAt: nowIso,
      history: [
        ...existing.history,
        this.#historyEntry({
          kind: "updated",
          observedAt: observedIso,
          recordedAt: nowIso,
          changes,
          session,
        }),
      ],
    };

    await this.#persist(
      withReview(
        { ...doc, ships: doc.ships.map((s) => (s.shipId === shipId ? updated : s)) },
        session,
        shipId,
        "changed",
        nowIso,
      ),
    );
    return { changed: true, changes, entry: updated, sessionId: session?.sessionId ?? null };
  }

  /**
   * Reconfirm that the saved values are still correct. Values are untouched;
   * only `observedAt`, `recordedAt` and `lastConfirmedAt` move, and a
   * `confirmed` history entry with NO changes is appended.
   */
  async confirmShip(shipId: string, observedAt: Date): Promise<DockShip> {
    const doc = await this.#storage.load();
    const existing = this.#requireDockShip(doc, shipId);

    const session = activeSession(doc);
    const nowIso = toIsoTimestamp(this.#now());
    const observedIso = toIsoTimestamp(observedAt);

    const confirmed: DockShip = {
      ...existing,
      observedAt: observedIso,
      recordedAt: nowIso,
      lastConfirmedAt: nowIso,
      history: [
        ...existing.history,
        this.#historyEntry({
          kind: "confirmed",
          observedAt: observedIso,
          recordedAt: nowIso,
          changes: [],
          session,
        }),
      ],
    };

    await this.#persist(
      withReview(
        { ...doc, ships: doc.ships.map((s) => (s.shipId === shipId ? confirmed : s)) },
        session,
        shipId,
        "confirmed",
        nowIso,
      ),
    );
    return confirmed;
  }

  // ---------- equipment inventory ----------

  /**
   * Every owned physical copy. A stored copy whose equipmentId is no longer in
   * master data is still returned — unresolved identities are preserved, never
   * silently dropped.
   */
  async listEquipmentCopies(): Promise<readonly EquipmentCopy[]> {
    const doc = await this.#storage.load();
    return doc.equipment;
  }

  /** The copies of one canonical equipment item. */
  async equipmentCopies(equipmentId: string): Promise<readonly EquipmentCopy[]> {
    const doc = await this.#storage.load();
    return doc.equipment.filter((c) => c.equipmentId === equipmentId);
  }

  /**
   * Add `count` distinct physical copies at the same enhancement level.
   *
   * Each copy gets its own stable `copyId`: three Twin 410mm guns are three
   * records, not a quantity of three, so they can later diverge and be assigned
   * individually.
   */
  async addEquipmentCopies(
    equipmentId: string,
    enhancement: number,
    count = 1,
  ): Promise<readonly EquipmentCopy[]> {
    const doc = await this.#storage.load();
    const item = this.#requireMasterEquipment(equipmentId);
    validateEnhancement(item, enhancement);

    if (!Number.isInteger(count) || count < 1 || count > MAX_COPIES_PER_REQUEST) {
      throw new AccountError(
        "invalid-copy-count",
        `copy count must be a whole number between 1 and ${MAX_COPIES_PER_REQUEST}, got ${count}.`,
      );
    }

    const nowIso = toIsoTimestamp(this.#now());
    const added: EquipmentCopy[] = Array.from({ length: count }, () => ({
      copyId: this.#newId(),
      equipmentId,
      enhancement,
      addedAt: nowIso,
      updatedAt: nowIso,
    }));

    await this.#persist({ ...doc, equipment: [...doc.equipment, ...added] });
    return added;
  }

  /** Change ONE exact copy. Every other copy is untouched. */
  async updateEquipmentCopy(copyId: string, enhancement: number): Promise<EquipmentCopy> {
    const doc = await this.#storage.load();
    const existing = doc.equipment.find((c) => c.copyId === copyId);
    if (!existing) {
      throw new AccountError(
        "equipment-copy-not-found",
        `no equipment copy with id ${copyId} is in your inventory.`,
      );
    }

    const item = this.#requireMasterEquipment(existing.equipmentId);
    validateEnhancement(item, enhancement);

    const updated: EquipmentCopy = {
      ...existing,
      enhancement,
      updatedAt: toIsoTimestamp(this.#now()),
    };

    await this.#persist({
      ...doc,
      equipment: doc.equipment.map((c) => (c.copyId === copyId ? updated : c)),
    });
    return updated;
  }

  /**
   * Remove ONE exact copy, by its stable copy id. Siblings are untouched.
   *
   * An EQUIPPED copy cannot be deleted — it must be unequipped first, so a
   * loadout can never point at an item that no longer exists.
   */
  async removeEquipmentCopy(copyId: string): Promise<EquipmentCopy> {
    const doc = await this.#storage.load();
    const existing = doc.equipment.find((c) => c.copyId === copyId);
    if (!existing) {
      throw new AccountError(
        "equipment-copy-not-found",
        `no equipment copy with id ${copyId} is in your inventory.`,
      );
    }

    const assignment = doc.assignments.find((a) => a.copyId === copyId);
    if (assignment !== undefined) {
      const ship = this.#master.getShip(assignment.shipId);
      const where = ship === null ? assignment.shipId : ship.name;
      throw new AccountError(
        "copy-is-equipped",
        `This copy is equipped on ${where}. Remove it from the ship before deleting it.`,
      );
    }

    await this.#persist({
      ...doc,
      equipment: doc.equipment.filter((c) => c.copyId !== copyId),
    });
    return existing;
  }

  // ---------- equipment loadouts ----------

  async listAssignments(): Promise<readonly EquipmentAssignment[]> {
    const doc = await this.#storage.load();
    return doc.assignments;
  }

  /** Where this exact physical copy is equipped, if anywhere. */
  async assignmentForCopy(copyId: string): Promise<EquipmentAssignment | null> {
    const doc = await this.#storage.load();
    return doc.assignments.find((a) => a.copyId === copyId) ?? null;
  }

  async isCopyEquipped(copyId: string): Promise<boolean> {
    return (await this.assignmentForCopy(copyId)) !== null;
  }

  /**
   * The ship's real slots, each with whatever occupies it.
   *
   * Stored assignments that no longer resolve are reported under `unresolved`
   * rather than dropped.
   */
  async shipLoadout(shipId: string): Promise<ShipLoadout> {
    const doc = await this.#storage.load();
    const ship = this.#requireMasterShip(shipId);
    const copies = new Map(doc.equipment.map((c) => [c.copyId, c]));
    const mine = doc.assignments.filter((a) => a.shipId === shipId);

    const slots: LoadoutSlot[] = ship.slots.map((slot) => {
      const assignment = mine.find((a) => a.slotId === slot.slotId) ?? null;
      const copy = assignment ? (copies.get(assignment.copyId) ?? null) : null;
      const equipment = copy ? this.#master.getEquipment(copy.equipmentId) : null;
      return { slot, assignment, copy, equipment };
    });

    const knownSlotIds = new Set(ship.slots.map((s) => s.slotId));
    const unresolved: UnresolvedAssignment[] = [];
    for (const a of mine) {
      const problems: string[] = [];
      if (!knownSlotIds.has(a.slotId)) problems.push("slot-not-found");
      const copy = copies.get(a.copyId);
      if (copy === undefined) problems.push("copy-not-found");
      else if (this.#master.getEquipment(copy.equipmentId) === null) {
        problems.push("equipment-unresolved");
      }
      if (problems.length > 0) unresolved.push({ assignment: a, problems });
    }

    return { ship, slots, unresolved };
  }

  /** The single authority for "can this copy go here?". */
  async evaluateAssignment(
    shipId: string,
    slotId: string,
    copyId: string,
  ): Promise<CompatibilityResult> {
    const doc = await this.#storage.load();
    const ship = this.#master.getShip(shipId);
    const slot = ship?.slots.find((s) => s.slotId === slotId) ?? null;
    const copy = doc.equipment.find((c) => c.copyId === copyId) ?? null;
    const equipment = copy ? this.#master.getEquipment(copy.equipmentId) : null;

    return evaluateAssignment({
      ship,
      slot,
      copy,
      equipment,
      inDock: doc.ships.some((s) => s.shipId === shipId),
      assignments: doc.assignments,
    });
  }

  /** Owned copies for a slot, split into compatible / elsewhere / incompatible. */
  async candidatesForSlot(shipId: string, slotId: string): Promise<SlotCandidates> {
    const doc = await this.#storage.load();
    const ship = this.#requireMasterShip(shipId);
    const slot = ship.slots.find((s) => s.slotId === slotId);
    if (slot === undefined) {
      throw new AccountError("assignment-not-found", `Slot ${slotId} does not exist on ${ship.name}.`);
    }

    const inDock = doc.ships.some((s) => s.shipId === shipId);
    const compatible: EquipmentCopy[] = [];
    const assignedElsewhere: EquipmentCopy[] = [];
    const incompatible: { copy: EquipmentCopy; result: CompatibilityResult }[] = [];

    for (const copy of doc.equipment) {
      const result = evaluateAssignment({
        ship,
        slot,
        copy,
        equipment: this.#master.getEquipment(copy.equipmentId),
        inDock,
        assignments: doc.assignments,
      });

      if (result.ok) {
        compatible.push(copy);
        continue;
      }
      const codes = result.reasons.map((r) => r.reason);
      // "Already equipped elsewhere" is its own bucket: the item itself fits.
      if (
        codes.includes("copy-already-assigned") &&
        !codes.some((c) => c !== "copy-already-assigned" && c !== "slot-already-occupied")
      ) {
        assignedElsewhere.push(copy);
        continue;
      }
      incompatible.push({ copy, result });
    }

    return { compatible, assignedElsewhere, incompatible };
  }

  /**
   * Assign ONE exact copy to ONE exact slot.
   *
   * The compatibility service is the authority — nothing is written unless it
   * says yes, so both uniqueness invariants hold by construction.
   */
  async assignEquipment(
    shipId: string,
    slotId: string,
    copyId: string,
  ): Promise<EquipmentAssignment> {
    const doc = await this.#storage.load();
    const result = await this.evaluateAssignment(shipId, slotId, copyId);
    if (!result.ok) {
      const detail = result.reasons.map((r) => r.detail).join(" ");
      throw new AccountError("incompatible-assignment", detail || "This assignment is not valid.");
    }

    const nowIso = toIsoTimestamp(this.#now());
    const existing = doc.assignments.find((a) => a.copyId === copyId);
    const assignment: EquipmentAssignment = {
      copyId,
      shipId,
      slotId,
      assignedAt: existing?.assignedAt ?? nowIso,
      updatedAt: nowIso,
    };

    await this.#persist({
      ...doc,
      assignments: [...doc.assignments.filter((a) => a.copyId !== copyId), assignment],
    });
    return assignment;
  }

  /** Remove ONLY the assignment in this exact slot. Others are untouched. */
  async unassignSlot(shipId: string, slotId: string): Promise<EquipmentAssignment> {
    const doc = await this.#storage.load();
    const existing = doc.assignments.find((a) => a.shipId === shipId && a.slotId === slotId);
    if (existing === undefined) {
      throw new AccountError("assignment-not-found", "That slot is already empty.");
    }

    await this.#persist({
      ...doc,
      assignments: doc.assignments.filter(
        (a) => !(a.shipId === shipId && a.slotId === slotId),
      ),
    });
    return existing;
  }

  /** Remove ONLY this exact copy's assignment, wherever it is. */
  async unassignCopy(copyId: string): Promise<EquipmentAssignment> {
    const doc = await this.#storage.load();
    const existing = doc.assignments.find((a) => a.copyId === copyId);
    if (existing === undefined) {
      throw new AccountError("assignment-not-found", "That copy is not equipped.");
    }

    await this.#persist({
      ...doc,
      assignments: doc.assignments.filter((a) => a.copyId !== copyId),
    });
    return existing;
  }

  // ---------- saved fleets ----------

  async listFleets(): Promise<readonly SavedFleet[]> {
    const doc = await this.#storage.load();
    return doc.fleets;
  }

  async getFleet(fleetId: string): Promise<SavedFleet> {
    const doc = await this.#storage.load();
    return this.#requireFleet(doc, fleetId);
  }

  /**
   * Resolve a saved fleet against CURRENT master + Dock data.
   *
   * Always returns all six canonical positions in order, filled or not. Stored
   * members that no longer resolve are reported under `unresolved` rather than
   * dropped.
   */
  async fleetView(fleetId: string): Promise<FleetView> {
    const doc = await this.#storage.load();
    return this.#viewFleet(doc, this.#requireFleet(doc, fleetId));
  }

  async fleetViews(): Promise<readonly FleetView[]> {
    const doc = await this.#storage.load();
    return doc.fleets.map((f) => this.#viewFleet(doc, f));
  }

  /** Create an empty fleet. A blank name gets the first free `Fleet N`. */
  async createFleet(name?: string | null): Promise<SavedFleet> {
    const doc = await this.#storage.load();
    const nowIso = toIsoTimestamp(this.#now());

    const resolved =
      name === undefined || name === null || name.trim() === ""
        ? nextDefaultFleetName(doc.fleets)
        : validateFleetName(name);

    const fleet: SavedFleet = {
      fleetId: this.#newId(),
      name: resolved,
      members: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await this.#persist({ ...doc, fleets: [...doc.fleets, fleet] });
    return fleet;
  }

  /** Change ONLY the name. Members and identity are untouched. */
  async renameFleet(fleetId: string, name: string): Promise<SavedFleet> {
    const doc = await this.#storage.load();
    const fleet = this.#requireFleet(doc, fleetId);
    const updated: SavedFleet = {
      ...fleet,
      name: validateFleetName(name),
      updatedAt: toIsoTimestamp(this.#now()),
    };

    await this.#persist({
      ...doc,
      fleets: doc.fleets.map((f) => (f.fleetId === fleetId ? updated : f)),
    });
    return updated;
  }

  /**
   * Delete ONE fleet. A fleet is only a template: nothing else in the account —
   * Dock ships, progression, inventory, loadouts, other fleets — is touched.
   */
  async deleteFleet(fleetId: string): Promise<SavedFleet> {
    const doc = await this.#storage.load();
    const fleet = this.#requireFleet(doc, fleetId);

    await this.#persist({
      ...doc,
      fleets: doc.fleets.filter((f) => f.fleetId !== fleetId),
    });
    return fleet;
  }

  /** The single authority for "may this Dock ship stand in this position?". */
  async evaluateFleetPlacement(
    fleetId: string,
    positionId: string,
    shipId: string,
  ): Promise<FleetPlacementResult> {
    const doc = await this.#storage.load();
    const fleet = this.#requireFleet(doc, fleetId);
    return evaluateFleetPlacement(doc, fleet, positionId, shipId, this.#master);
  }

  /**
   * Put ONE Dock ship in ONE canonical position.
   *
   * Nothing is written unless the evaluation says yes, so "one ship per fleet"
   * and "one ship per position" hold by construction. An occupied position is
   * never silently replaced.
   */
  async assignShipToPosition(
    fleetId: string,
    positionId: string,
    shipId: string,
  ): Promise<SavedFleet> {
    const doc = await this.#storage.load();
    const fleet = this.#requireFleet(doc, fleetId);

    const result = evaluateFleetPlacement(doc, fleet, positionId, shipId, this.#master);
    if (!result.ok) {
      const first = result.reasons[0]!;
      throw new AccountError(first.reason, result.reasons.map((r) => r.detail).join(" "));
    }

    const updated: SavedFleet = {
      ...fleet,
      members: [...fleet.members, { positionId, shipId }],
      updatedAt: toIsoTimestamp(this.#now()),
    };

    await this.#persist({
      ...doc,
      fleets: doc.fleets.map((f) => (f.fleetId === fleetId ? updated : f)),
    });
    return updated;
  }

  /** Clear ONLY this exact position. Every other member is untouched. */
  async removeShipFromPosition(fleetId: string, positionId: string): Promise<FleetMember> {
    const doc = await this.#storage.load();
    const fleet = this.#requireFleet(doc, fleetId);

    const member = fleet.members.find((m) => m.positionId === positionId);
    if (member === undefined) {
      throw new AccountError("position-not-found", "That position is already empty.");
    }

    const updated: SavedFleet = {
      ...fleet,
      members: fleet.members.filter((m) => m.positionId !== positionId),
      updatedAt: toIsoTimestamp(this.#now()),
    };

    await this.#persist({
      ...doc,
      fleets: doc.fleets.map((f) => (f.fleetId === fleetId ? updated : f)),
    });
    return member;
  }

  /**
   * Dock ships for a position, split into compatible / already-used /
   * incompatible. ONLY ships in the personal Dock are considered — a fleet is
   * built from what you own.
   */
  async fleetCandidates(fleetId: string, positionId: string): Promise<FleetCandidates> {
    const doc = await this.#storage.load();
    const fleet = this.#requireFleet(doc, fleetId);

    const position = getSurfacePosition(positionId);
    if (position === null) {
      throw new AccountError("position-not-found", `${positionId} is not a fleet position.`);
    }

    const compatible: FleetCandidate[] = [];
    const alreadyUsed: FleetCandidate[] = [];
    const incompatible: FleetCandidates["incompatible"][number][] = [];

    for (const dock of doc.ships) {
      const ship = this.#master.getShip(dock.shipId);
      // A Dock ship whose master record vanished cannot be offered as a choice.
      if (ship === null) continue;

      const candidate: FleetCandidate = {
        shipId: dock.shipId,
        ship,
        dock,
        equippedCount: doc.assignments.filter((a) => a.shipId === dock.shipId).length,
      };

      const result = evaluateFleetPlacement(doc, fleet, positionId, dock.shipId, this.#master);
      if (result.ok) {
        compatible.push(candidate);
        continue;
      }

      const codes = result.reasons.map((r) => r.reason);
      // "Already standing elsewhere in this fleet" is its own bucket: the ship
      // itself fits the position perfectly well.
      if (
        codes.includes("ship-already-in-fleet") &&
        !codes.some((c) => c !== "ship-already-in-fleet" && c !== "position-occupied")
      ) {
        alreadyUsed.push(candidate);
        continue;
      }
      incompatible.push({ candidate, reasons: result.reasons });
    }

    return {
      position,
      compatible: sortCandidates(compatible),
      alreadyUsed: sortCandidates(alreadyUsed),
      incompatible,
    };
  }

  #requireFleet(doc: AccountDocument, fleetId: string): SavedFleet {
    const fleet = doc.fleets.find((f) => f.fleetId === fleetId);
    if (!fleet) {
      throw new AccountError("fleet-not-found", `Fleet ${fleetId} does not exist.`);
    }
    return fleet;
  }

  #viewFleet(doc: AccountDocument, fleet: SavedFleet): FleetView {
    const equippedCount = (shipId: string): number =>
      doc.assignments.filter((a) => a.shipId === shipId).length;

    const slots: FleetSlot[] = SURFACE_POSITIONS.map((position) => {
      const member = fleet.members.find((m) => m.positionId === position.positionId);
      if (member === undefined) {
        return { position, shipId: null, ship: null, dock: null, equippedCount: 0 };
      }
      const ship = this.#master.getShip(member.shipId);
      const dock = doc.ships.find((s) => s.shipId === member.shipId) ?? null;
      return {
        position,
        shipId: member.shipId,
        ship,
        dock,
        equippedCount: equippedCount(member.shipId),
      };
    });

    // Anything stored that no longer resolves. Reported, never repaired.
    const unresolved: UnresolvedFleetMember[] = [];
    for (const member of fleet.members) {
      const problems: string[] = [];
      const position = getSurfacePosition(member.positionId);
      if (position === null) problems.push("position-not-found");

      const ship = this.#master.getShip(member.shipId);
      if (ship === null) problems.push("ship-not-found");
      else {
        if (!doc.ships.some((s) => s.shipId === member.shipId)) problems.push("ship-not-in-dock");
        // A ship whose formation side no longer suits the position it is stored
        // in — e.g. master data reclassified its hull.
        if (position !== null) {
          const placement = evaluatePlacement({ ship, position });
          if (!placement.ok) problems.push(...placement.reasons.map((r) => r.reason));
        }
      }
      if (problems.length > 0) unresolved.push({ member, problems });
    }

    return { fleet, slots, unresolved, status: fleetStatus(slots, unresolved) };
  }

  #requireMasterEquipment(equipmentId: string): MasterEquipmentView {
    const item = this.#master.getEquipment(equipmentId);
    if (!item) {
      throw new AccountError(
        "equipment-not-found",
        `equipment ${equipmentId} is not present in current master data.`,
      );
    }
    return item;
  }

  /** Master ship must exist to ADD or EDIT — but never to LOAD or SHOW. */
  #requireMasterShip(shipId: string): MasterShipView {
    const ship = this.#master.getShip(shipId);
    if (!ship) {
      throw new AccountError(
        "ship-not-found",
        `ship ${shipId} is not present in current master data.`,
      );
    }
    return ship;
  }

  #requireDockShip(doc: AccountDocument, shipId: string): DockShip {
    const entry = doc.ships.find((s) => s.shipId === shipId);
    if (!entry) {
      throw new AccountError(
        "ship-not-in-dock",
        `ship ${shipId} is not in your Dock. Use \`add\` first.`,
      );
    }
    return entry;
  }

  #historyEntry(input: {
    kind: HistoryEntry["kind"];
    observedAt: string;
    recordedAt: string;
    changes: FieldChange[];
    session: ReviewSession | null;
  }): HistoryEntry {
    return {
      entryId: this.#newId(),
      kind: input.kind,
      observedAt: input.observedAt,
      recordedAt: input.recordedAt,
      changes: input.changes,
      // Only present inside a session — keeps pre-review files byte-compatible.
      ...(input.session !== null ? { sessionId: input.session.sessionId } : {}),
    };
  }

  async #persist(doc: AccountDocument): Promise<void> {
    // Deterministic ordering, independent of insertion order. Equipment copies
    // sort by (equipmentId, addedAt, copyId) so siblings stay grouped and stable.
    const ships = [...doc.ships].sort((a, b) => a.shipId.localeCompare(b.shipId));
    const equipment = [...doc.equipment].sort(
      (a, b) =>
        a.equipmentId.localeCompare(b.equipmentId) ||
        a.addedAt.localeCompare(b.addedAt) ||
        a.copyId.localeCompare(b.copyId),
    );
    const assignments = [...doc.assignments].sort(
      (a, b) =>
        a.shipId.localeCompare(b.shipId) ||
        a.slotId.localeCompare(b.slotId) ||
        a.copyId.localeCompare(b.copyId),
    );
    // Fleets sort by (createdAt, fleetId); members by the position's canonical
    // deployment order, so a saved fleet reads top-to-bottom in fleet order.
    const fleets = [...doc.fleets]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.fleetId.localeCompare(b.fleetId))
      .map((f) => ({
        ...f,
        members: [...f.members].sort(
          (a, b) => positionOrder(a.positionId) - positionOrder(b.positionId),
        ),
      }));
    await this.#storage.save({ ...doc, ships, equipment, assignments, fleets });
  }
}

/**
 * Deployment order of a position id. An id that is no longer canonical sorts
 * last rather than throwing — a stored member must survive being written back.
 */
function positionOrder(positionId: string): number {
  return getSurfacePosition(positionId)?.order ?? Number.MAX_SAFE_INTEGER;
}

/** Trimmed, non-empty, bounded. Names need NOT be unique. */
export function validateFleetName(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "") {
    throw new AccountError("invalid-fleet-name", "A fleet name cannot be empty.");
  }
  if (trimmed.length > MAX_FLEET_NAME_LENGTH) {
    throw new AccountError(
      "invalid-fleet-name",
      `A fleet name may be at most ${MAX_FLEET_NAME_LENGTH} characters.`,
    );
  }
  return trimmed;
}

/**
 * The first FREE `Fleet N`, so deleting "Fleet 2" makes that name available
 * again rather than counting for ever upwards.
 */
export function nextDefaultFleetName(fleets: readonly SavedFleet[]): string {
  const taken = new Set<number>();
  for (const f of fleets) {
    const m = /^Fleet (\d+)$/.exec(f.name);
    if (m) taken.add(Number(m[1]));
  }
  let n = 1;
  while (taken.has(n)) n += 1;
  return `Fleet ${n}`;
}

/**
 * Compatible candidates are ordered by level (highest first), then English
 * name, then canonical id — fully deterministic, and never by any subjective
 * measure of strength. A ship with no recorded level sorts after every ship
 * that has one.
 */
function sortCandidates(candidates: readonly FleetCandidate[]): FleetCandidate[] {
  return [...candidates].sort(
    (a, b) =>
      (b.dock.level ?? -1) - (a.dock.level ?? -1) ||
      a.ship.name.localeCompare(b.ship.name) ||
      a.shipId.localeCompare(b.shipId),
  );
}

/**
 * Purely structural. It counts and it checks resolution — it never judges a
 * fleet's quality, and deliberately has no notion of strong/weak/optimal.
 */
function fleetStatus(
  slots: readonly FleetSlot[],
  unresolved: readonly UnresolvedFleetMember[],
): FleetStatus {
  const filled = slots.filter((s) => s.shipId !== null);
  const mainCount = filled.filter((s) => s.position.side === "main").length;
  const vanguardCount = filled.filter((s) => s.position.side === "vanguard").length;
  const flagshipPresent = filled.some((s) => s.position.isFlagship);

  const filledPositions = filled.length;
  const complete = filledPositions === slots.length;
  const valid = unresolved.length === 0;

  const status: FleetStatusCode = !valid
    ? "needs-attention"
    : filledPositions === 0
      ? "empty"
      : complete
        ? "complete"
        : "incomplete";

  return {
    filledPositions,
    emptyPositions: slots.length - filledPositions,
    mainCount,
    vanguardCount,
    flagshipPresent,
    complete,
    valid,
    unresolvedCount: unresolved.length,
    status,
  };
}

/**
 * Can this ship stand in this position of this fleet?
 *
 * Formation eligibility is NOT reimplemented here — it is delegated whole to
 * `evaluatePlacement` in `src/fleet/formation.ts`, which stays the only place
 * that knows what a formation side means. This function adds only the rules
 * that need the ACCOUNT: Dock ownership, one-ship-per-fleet, and the
 * one-ship-per-position rule.
 *
 * Checks run in a fixed order so the FIRST reason is always the most
 * fundamental one, which is the code the API surfaces.
 */
function evaluateFleetPlacement(
  doc: AccountDocument,
  fleet: SavedFleet,
  positionId: string,
  shipId: string,
  master: MasterData,
): FleetPlacementResult {
  const reasons: FleetPlacementIssue[] = [];

  const position = getSurfacePosition(positionId);
  const ship = master.getShip(shipId);

  // 1-3. Ship in master data, position canonical, side eligible for the position.
  const placement = evaluatePlacement({ ship, position });
  reasons.push(...placement.reasons);

  // Without a real ship AND a real position nothing further can be checked.
  if (ship === null || position === null) {
    return { ok: false, reasons };
  }

  // 4. A fleet is built only from ships you actually own.
  if (!doc.ships.some((s) => s.shipId === shipId)) {
    reasons.push({
      reason: "ship-not-in-dock",
      detail: `${ship.name} is not in your Dock. Add it before putting it in a fleet.`,
    });
  }

  // 5. One ship stands in at most ONE position of a given fleet. (It may still
  //    appear in a DIFFERENT saved fleet — templates are independent.)
  const elsewhere = fleet.members.find(
    (m) => m.shipId === shipId && m.positionId !== positionId,
  );
  if (elsewhere !== undefined) {
    reasons.push({
      reason: "ship-already-in-fleet",
      detail: `${ship.name} already stands in another position of this fleet.`,
    });
  }

  // 6. A position holds at most ONE ship, and is never silently replaced.
  const occupant = fleet.members.find((m) => m.positionId === positionId);
  if (occupant !== undefined) {
    reasons.push({
      reason: "position-occupied",
      detail: "That position already holds a ship. Remove it first.",
    });
  }

  return { ok: reasons.length === 0, reasons };
}

/**
 * Mark a ship reviewed in the active session, if there is one.
 *
 * A ship appears at most once per session, so a second review of the same ship
 * cannot inflate the count. `changed` beats `confirmed`: once a session altered
 * a ship, confirming it later does not downgrade it to "unchanged".
 */
function withReview(
  doc: AccountDocument,
  session: ReviewSession | null,
  shipId: string,
  outcome: ReviewOutcome,
  reviewedAt: string,
): AccountDocument {
  if (session === null) return doc;

  const previous = session.reviewed.find((r) => r.shipId === shipId);
  const entry: ReviewedShip = {
    shipId,
    outcome: previous?.outcome === "changed" ? "changed" : outcome,
    reviewedAt,
    addedDuringSession:
      previous?.addedDuringSession ?? !session.snapshotShipIds.includes(shipId),
  };

  const reviewed = [
    ...session.reviewed.filter((r) => r.shipId !== shipId),
    entry,
  ].sort((a, b) => a.shipId.localeCompare(b.shipId));

  const updated: ReviewSession = { ...session, reviewed };
  return {
    ...doc,
    reviews: doc.reviews.map((r) => (r.sessionId === session.sessionId ? updated : r)),
  };
}

export function summarizeReview(session: ReviewSession): ReviewSessionSummary {
  const reviewedIds = new Set(session.reviewed.map((r) => r.shipId));
  const pendingShipIds = session.snapshotShipIds.filter((id) => !reviewedIds.has(id));
  return {
    session,
    snapshotCount: session.snapshotShipIds.length,
    reviewedCount: session.reviewed.length,
    changedCount: session.reviewed.filter((r) => r.outcome === "changed").length,
    confirmedCount: session.reviewed.filter((r) => r.outcome === "confirmed").length,
    addedDuringSessionCount: session.reviewed.filter((r) => r.addedDuringSession).length,
    pendingShipIds,
    complete: pendingShipIds.length === 0,
  };
}

/** A sane ceiling for one batch-add request. */
export const MAX_COPIES_PER_REQUEST = 50;

/**
 * Enhancement is 0..maxEnhancement, using the item's REAL master maximum.
 *
 * The cap is per-item (observed values: 3, 6, 7, 10, 11, 13) and is trustworthy:
 * for every equipment record with stats, there is exactly one stat value per
 * enhancement step (`values.length === maxLevel + 1`). No +10/+13 is assumed.
 */
export function validateEnhancement(item: MasterEquipmentView, enhancement: number): void {
  if (!Number.isInteger(enhancement) || enhancement < 0) {
    throw new AccountError(
      "invalid-enhancement",
      `enhancement must be a whole number of 0 or more, got ${enhancement}.`,
    );
  }
  if (enhancement > item.maxEnhancement) {
    throw new AccountError(
      "invalid-enhancement",
      `${item.name} enhances to +${item.maxEnhancement} at most, got +${enhancement}.`,
    );
  }
}

function sortSkills(skills: readonly SkillProgress[]): SkillProgress[] {
  return [...skills].sort((a, b) => a.skillId.localeCompare(b.skillId));
}

export function validateProgress(ship: MasterShipView, progress: ObservedProgress): void {
  if (progress.level !== null && (!Number.isInteger(progress.level) || progress.level < 1)) {
    throw new AccountError(
      "invalid-level",
      `ship level must be a positive integer, got ${progress.level}.`,
    );
  }

  const byId = new Map(ship.skills.map((s) => [s.id, s]));
  const seen = new Set<string>();

  for (const entered of progress.skills) {
    const skill = byId.get(entered.skillId);
    if (!skill) {
      throw new AccountError(
        "skill-not-on-ship",
        `skill ${entered.skillId} is not one of ${ship.name}'s skills ` +
          `(${ship.skills.map((s) => s.id).join(", ") || "none"}).`,
      );
    }
    if (seen.has(entered.skillId)) {
      throw new AccountError(
        "skill-not-on-ship",
        `skill ${entered.skillId} was given twice for ${ship.name}.`,
      );
    }
    seen.add(entered.skillId);

    if (!Number.isInteger(entered.level) || entered.level < 1) {
      throw new AccountError(
        "invalid-level",
        `skill level for ${skill.name} must be a positive integer, got ${entered.level}.`,
      );
    }
    // Master defines maxLevel for every ship-attached skill; honour it when it
    // is meaningful (>= 1) and fall back to "any positive integer" if it is not.
    if (skill.maxLevel >= 1 && entered.level > skill.maxLevel) {
      throw new AccountError(
        "invalid-level",
        `skill level for ${skill.name} must be between 1 and ${skill.maxLevel}, got ${entered.level}.`,
      );
    }
  }
}

export function diffProgress(
  previous: Pick<DockShip, "level" | "skills">,
  next: { level: number | null; skills: readonly SkillProgress[] },
): FieldChange[] {
  const changes: FieldChange[] = [];

  if (previous.level !== next.level) {
    changes.push({ field: "level", from: previous.level, to: next.level });
  }

  const prevSkills = new Map(previous.skills.map((s) => [s.skillId, s.level]));
  const nextSkills = new Map(next.skills.map((s) => [s.skillId, s.level]));
  const ids = [...new Set([...prevSkills.keys(), ...nextSkills.keys()])].sort((a, b) =>
    a.localeCompare(b),
  );

  for (const id of ids) {
    const from = prevSkills.get(id) ?? null;
    const to = nextSkills.get(id) ?? null;
    if (from !== to) changes.push({ field: skillField(id), from, to });
  }

  return changes;
}

export function describeHistoryEntry(entry: HistoryEntry): string {
  if (entry.kind === "confirmed") return "confirmed unchanged";
  if (entry.changes.length === 0) return entry.kind;
  const parts = entry.changes.map(
    (c) => `${c.field} ${c.from === null ? "—" : c.from} → ${c.to === null ? "—" : c.to}`,
  );
  return `${entry.kind}: ${parts.join(", ")}`;
}
