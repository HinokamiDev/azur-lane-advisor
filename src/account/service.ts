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
  activeSession,
  emptyAccount,
  skillField,
  type AccountDocument,
  type DockShip,
  type EquipmentAssignment,
  type EquipmentCopy,
  type FieldChange,
  type HistoryEntry,
  type ReviewedShip,
  type ReviewOutcome,
  type ReviewSession,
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
    await this.#storage.save({ ...doc, ships, equipment, assignments });
  }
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
