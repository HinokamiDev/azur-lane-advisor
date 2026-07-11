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

export const AccountDocument = z.object({
  schemaVersion: z.literal(ACCOUNT_SCHEMA_VERSION),
  createdAt: IsoTimestamp,
  ships: z.array(DockShip),
});
export type AccountDocument = z.infer<typeof AccountDocument>;

/** Loose envelope, parsed first so an unsupported version gets a clear error. */
export const AccountEnvelope = z.object({
  schemaVersion: z.number().int(),
});

export function emptyAccount(createdAt: string): AccountDocument {
  return { schemaVersion: ACCOUNT_SCHEMA_VERSION, createdAt, ships: [] };
}

export function skillField(skillId: string): string {
  return `skill:${skillId}`;
}
