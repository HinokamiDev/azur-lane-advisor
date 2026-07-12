import { z } from "zod";

/**
 * Persisted schema version for the personal account document.
 *
 * Bumping this is a breaking change: `json-file-storage.ts` rejects any
 * document whose version it does not recognise rather than guessing at a
 * migration.
 */
export const ACCOUNT_SCHEMA_VERSION = 1;

/**
 * Timestamps are stored as ISO-8601 UTC instants (`toISOString()`), which is
 * timezone-safe: the stored value means the same moment regardless of where it
 * is later read.
 */
export const IsoTimestamp = z
  .string()
  .refine(
    (s) => /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(s) && !Number.isNaN(Date.parse(s)),
    "must be an ISO-8601 UTC timestamp (e.g. 2026-07-11T00:00:00.000Z)",
  );

/**
 * Master data defines no ship level cap (see README) — any positive integer is
 * accepted. Skill levels ARE capped, against the skill's own `maxLevel`, in
 * `service.ts`, because master data does define that.
 */
export const Level = z.number().int().positive();

export const SkillProgress = z.object({
  skillId: z.string().min(1),
  level: Level,
});
export type SkillProgress = z.infer<typeof SkillProgress>;

/**
 * A single before/after value change. `field` is either `"level"` or
 * `"skill:<skillId>"`. `null` means "no value recorded".
 */
export const FieldChange = z.object({
  field: z.string().min(1),
  from: Level.nullable(),
  to: Level.nullable(),
});
export type FieldChange = z.infer<typeof FieldChange>;

/**
 * `confirmed` entries always carry an empty `changes` array — a confirmation
 * records that nothing changed and must never fabricate a state change.
 */
export const HistoryEntryKind = z.enum(["added", "updated", "confirmed"]);
export type HistoryEntryKind = z.infer<typeof HistoryEntryKind>;

export const HistoryEntry = z.object({
  entryId: z.string().min(1),
  kind: HistoryEntryKind,
  observedAt: IsoTimestamp,
  recordedAt: IsoTimestamp,
  changes: z.array(FieldChange),
  /**
   * Set when the entry was created during an active review session, so every
   * operation stays traceable to the pass it belonged to. Absent for entries
   * made outside a session — including every entry in a pre-review account file.
   */
  sessionId: z.string().min(1).optional(),
});
export type HistoryEntry = z.infer<typeof HistoryEntry>;

/**
 * One ship in the personal Dock.
 *
 * The ONLY master-data information stored is `shipId`, the canonical master id.
 * Names, rarity, faction and skill descriptions are deliberately NOT copied in
 * — they are resolved from current master data at display time, so a master
 * refresh updates them without touching personal records.
 *
 * The three time fields answer three different questions:
 *   observedAt      — when the user last SAW this state in the game
 *   recordedAt      — when the tracker last WROTE this record
 *   lastConfirmedAt — when the user last confirmed the values were still
 *                     correct WITHOUT changing them (null until first confirm)
 */
export const DockShip = z.object({
  recordId: z.string().min(1),
  shipId: z.string().min(1),
  level: Level.nullable(),
  skills: z.array(SkillProgress),
  addedAt: IsoTimestamp,
  observedAt: IsoTimestamp,
  recordedAt: IsoTimestamp,
  lastConfirmedAt: IsoTimestamp.nullable(),
  history: z.array(HistoryEntry),
});
export type DockShip = z.infer<typeof DockShip>;

/**
 * How a ship was disposed of during one review session.
 *
 * `changed`   — an add or an edit that actually altered a value.
 * `confirmed` — a confirm: the user checked and nothing had changed.
 *
 * A ship appears at most ONCE per session, so reviewing it twice cannot inflate
 * the reviewed count. If a ship is both changed and confirmed in one session,
 * `changed` wins — the session did alter it.
 */
export const ReviewOutcome = z.enum(["changed", "confirmed"]);
export type ReviewOutcome = z.infer<typeof ReviewOutcome>;

export const ReviewedShip = z.object({
  shipId: z.string().min(1),
  outcome: ReviewOutcome,
  reviewedAt: IsoTimestamp,
  /** True when the ship was not in the session's opening snapshot. */
  addedDuringSession: z.boolean(),
});
export type ReviewedShip = z.infer<typeof ReviewedShip>;

/**
 * One manual pass through the in-game Dock.
 *
 * `snapshotShipIds` freezes which personal Dock ships existed when the pass
 * began — that is the checklist. Ships added mid-session are reviewed but are
 * NOT retroactively added to the snapshot, so "pending" stays meaningful.
 *
 * A session never modifies ship values; it only groups the operations that do.
 */
export const ReviewSessionStatus = z.enum(["active", "finished"]);
export type ReviewSessionStatus = z.infer<typeof ReviewSessionStatus>;

export const ReviewSession = z.object({
  sessionId: z.string().min(1),
  status: ReviewSessionStatus,
  startedAt: IsoTimestamp,
  finishedAt: IsoTimestamp.nullable(),
  snapshotShipIds: z.array(z.string().min(1)),
  reviewed: z.array(ReviewedShip),
});
export type ReviewSession = z.infer<typeof ReviewSession>;

/**
 * ONE PHYSICAL COPY of an equipment item.
 *
 * Inventory is deliberately NOT "a quantity on a master record": the user owns
 * three separate Twin 410mm guns at +10, +6 and +0, and each is its own record
 * with its own stable `copyId`. Editing one must never touch another, and a
 * later phase must be able to assign one exact copy to one exact ship slot.
 *
 * The ONLY master information stored is `equipmentId`, the canonical id. Name,
 * rarity, faction, type, stats and icons are resolved from current master data.
 */
export const EquipmentCopy = z.object({
  /** Stable, user-created identity for this physical copy. */
  copyId: z.string().min(1),
  /** Canonical master equipment id. */
  equipmentId: z.string().min(1),
  /**
   * Enhancement level, starting at 0 (+0). The real per-item maximum comes from
   * master `maxLevel` and is enforced in service.ts — it is NOT a fixed +10/+13.
   */
  enhancement: z.number().int().nonnegative(),
  addedAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
});
export type EquipmentCopy = z.infer<typeof EquipmentCopy>;

/**
 * ONE equipment copy occupying ONE slot of ONE ship.
 *
 * Personal/reference data only: the exact physical `copyId`, the canonical
 * `shipId`, and the stable `slotId`. Ship name, equipment name, slot label,
 * type, rarity, stats, icon URL and compatibility lists are NEVER stored —
 * they all resolve from current master data at display time.
 *
 * Two invariants, enforced in service.ts + compatibility.ts:
 *   - a `copyId` appears in at most ONE assignment (no copy equipped twice);
 *   - a `(shipId, slotId)` pair holds at most ONE copy (no double-filled slot).
 */
export const EquipmentAssignment = z.object({
  copyId: z.string().min(1),
  shipId: z.string().min(1),
  slotId: z.string().min(1),
  assignedAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
});
export type EquipmentAssignment = z.infer<typeof EquipmentAssignment>;

/**
 * A saved fleet is a TEMPLATE, not a game state: it records which of your Dock
 * ships you intend to put in which canonical position.
 *
 * Personal/reference data only — the canonical `shipId` and the canonical
 * `positionId` from `src/fleet/formation.ts`. Ship name, level, hull, rarity,
 * portrait, formation side, equipment and the position's display label are
 * NEVER stored: they all resolve from current master + Dock data at read time.
 */
export const FleetMember = z.object({
  /** One of the canonical six surface position ids. Validated on write, not on load. */
  positionId: z.string().min(1),
  shipId: z.string().min(1),
});
export type FleetMember = z.infer<typeof FleetMember>;

/** Trimmed, non-empty, and bounded — a name is a label, not a document. */
export const MAX_FLEET_NAME_LENGTH = 60;

export const SavedFleet = z.object({
  /** Stable generated identity. Never derived from the name, so renaming is free. */
  fleetId: z.string().min(1),
  name: z.string().min(1).max(MAX_FLEET_NAME_LENGTH),
  /**
   * May be empty, and may be partially filled — an incomplete fleet is a normal,
   * savable state. At most one member per position, and no ship twice, are
   * enforced on WRITE in service.ts. A stored member that no longer resolves is
   * kept and reported, never silently dropped.
   */
  members: z.array(FleetMember),
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
});
export type SavedFleet = z.infer<typeof SavedFleet>;

export const AccountDocument = z.object({
  schemaVersion: z.literal(ACCOUNT_SCHEMA_VERSION),
  createdAt: IsoTimestamp,
  ships: z.array(DockShip),
  /**
   * Additive and defaulted: an account file written before review sessions
   * existed has no `reviews` key and still loads, at the same schemaVersion.
   * Finished sessions are retained — never pruned.
   */
  reviews: z.array(ReviewSession).default([]),
  /**
   * Additive and defaulted, exactly like `reviews`: an account file written
   * before equipment inventory existed has no `equipment` key and still loads,
   * at the same schemaVersion. Ship data is never touched.
   */
  equipment: z.array(EquipmentCopy).default([]),
  /**
   * Additive and defaulted, exactly like `reviews` and `equipment`: an account
   * file written before loadouts existed has no `assignments` key and still
   * loads, at the same schemaVersion. Ship and inventory data are untouched.
   */
  assignments: z.array(EquipmentAssignment).default([]),
  /**
   * Additive and defaulted, exactly like `reviews`, `equipment` and
   * `assignments`: an account file written before saved fleets existed has no
   * `fleets` key and still loads, at the same schemaVersion. Ship, inventory
   * and loadout data are untouched.
   */
  fleets: z.array(SavedFleet).default([]),
});
export type AccountDocument = z.infer<typeof AccountDocument>;

export function activeSession(doc: AccountDocument): ReviewSession | null {
  return doc.reviews.find((r) => r.status === "active") ?? null;
}

/** Loose envelope, parsed first so an unsupported version gets a clear error. */
export const AccountEnvelope = z.object({
  schemaVersion: z.number().int(),
});

export function emptyAccount(createdAt: string): AccountDocument {
  return {
    schemaVersion: ACCOUNT_SCHEMA_VERSION,
    createdAt,
    ships: [],
    reviews: [],
    equipment: [],
    assignments: [],
    fleets: [],
  };
}

export function skillField(skillId: string): string {
  return `skill:${skillId}`;
}
