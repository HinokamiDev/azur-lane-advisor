import { z } from "zod";

/**
 * Wire schemas for the local account API.
 *
 * Shared by the Node middleware and the browser client so the two cannot drift.
 * This module is PURE (zod only, no node:*) — it is imported into the browser
 * bundle. Nothing here re-implements account validation, diffing, history, or
 * timestamp logic; those live in src/account/ and stay there.
 */

export const API_BASE = "/api";

/** Skill as the detail panel needs it — resolved from CURRENT master data. */
export const ApiSkill = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  maxLevel: z.number().int(),
  /** Ordered icon references from the asset resolver. May be empty. */
  icons: z.array(z.string().url()),
  /** The user's saved level for this skill, if any. */
  savedLevel: z.number().int().positive().nullable(),
});
export type ApiSkill = z.infer<typeof ApiSkill>;

export const ApiFieldChange = z.object({
  field: z.string().min(1),
  /** Human-readable label resolved from master data (e.g. a skill name). */
  label: z.string().min(1),
  from: z.number().int().nullable(),
  to: z.number().int().nullable(),
});
export type ApiFieldChange = z.infer<typeof ApiFieldChange>;

export const ApiHistoryEntry = z.object({
  entryId: z.string().min(1),
  kind: z.enum(["added", "updated", "confirmed"]),
  observedAt: z.string().min(1),
  recordedAt: z.string().min(1),
  changes: z.array(ApiFieldChange),
});
export type ApiHistoryEntry = z.infer<typeof ApiHistoryEntry>;

/** The personal record. Absent when the ship is not in the Dock. */
export const ApiDockRecord = z.object({
  level: z.number().int().positive().nullable(),
  skills: z.array(z.object({ skillId: z.string().min(1), level: z.number().int().positive() })),
  addedAt: z.string().min(1),
  observedAt: z.string().min(1),
  recordedAt: z.string().min(1),
  lastConfirmedAt: z.string().min(1).nullable(),
  history: z.array(ApiHistoryEntry),
});
export type ApiDockRecord = z.infer<typeof ApiDockRecord>;

export const ApiShipDetail = z.object({
  /** Canonical identity. */
  id: z.string().min(1),
  /** Master display data, resolved live — never copied into account storage. */
  name: z.string().min(1),
  faction: z.string().min(1),
  hull: z.string().min(1),
  rarity: z.string().min(1),
  rarityCode: z.string().min(1),
  thumbnails: z.array(z.string().url()),
  paintings: z.array(z.string().url()),
  skills: z.array(ApiSkill),
  /** Null when the ship is not in the personal Dock. */
  dock: ApiDockRecord.nullable(),
});
export type ApiShipDetail = z.infer<typeof ApiShipDetail>;

/** One Dock entry, as the catalog cards need it. Canonical id + personal values only. */
export const ApiDockSummaryShip = z.object({
  shipId: z.string().min(1),
  level: z.number().int().positive().nullable(),
  observedAt: z.string().min(1),
  lastConfirmedAt: z.string().min(1).nullable(),
});
export type ApiDockSummaryShip = z.infer<typeof ApiDockSummaryShip>;

export const ApiAccountStatus = z.object({
  /** A missing account file is a normal state, not an error. */
  exists: z.boolean(),
  shipCount: z.number().int().nonnegative(),
  ships: z.array(ApiDockSummaryShip),
});
export type ApiAccountStatus = z.infer<typeof ApiAccountStatus>;

/** Request body for add-or-update. */
export const ApiProgressRequest = z.object({
  level: z.number().int().positive().nullable(),
  skills: z.array(z.object({ skillId: z.string().min(1), level: z.number().int().positive() })),
  /** "" = now, "2026-07-11" = that day 00:00 UTC, or a full ISO instant. */
  observedAt: z.string(),
});
export type ApiProgressRequest = z.infer<typeof ApiProgressRequest>;

export const ApiConfirmRequest = z.object({
  observedAt: z.string(),
});
export type ApiConfirmRequest = z.infer<typeof ApiConfirmRequest>;

export const ApiProgressResponse = z.object({
  /** `unchanged` means nothing was written — the user should confirm instead. */
  outcome: z.enum(["added", "updated", "unchanged"]),
  changes: z.array(ApiFieldChange),
  ship: ApiShipDetail,
});
export type ApiProgressResponse = z.infer<typeof ApiProgressResponse>;

export const ApiConfirmResponse = z.object({
  ship: ApiShipDetail,
});
export type ApiConfirmResponse = z.infer<typeof ApiConfirmResponse>;

export const ApiErrorBody = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
  }),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;

/* ---------------------------------------------------------------------------
 * Equipment inventory — physical copies.
 * ------------------------------------------------------------------------- */

/** One owned PHYSICAL COPY. Canonical equipment id + personal values only. */
export const ApiEquipmentCopy = z.object({
  copyId: z.string().min(1),
  equipmentId: z.string().min(1),
  enhancement: z.number().int().nonnegative(),
  addedAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type ApiEquipmentCopy = z.infer<typeof ApiEquipmentCopy>;

export const ApiInventorySummary = z.object({
  /** A missing account file is a normal state, not an error. */
  exists: z.boolean(),
  /** Total physical copies owned, across all equipment. */
  totalCopies: z.number().int().nonnegative(),
  /** How many distinct canonical equipment items are owned at all. */
  distinctEquipment: z.number().int().nonnegative(),
  /** copies indexed by canonical equipment id. */
  byEquipmentId: z.record(z.string(), z.array(ApiEquipmentCopy)),
});
export type ApiInventorySummary = z.infer<typeof ApiInventorySummary>;

export const ApiEquipmentStat = z.object({
  stat: z.string().min(1),
  label: z.string().min(1),
  base: z.number(),
  max: z.number(),
});

export const ApiEquipmentDetail = z.object({
  id: z.string().min(1),
  /** Master display data, resolved live — never copied into account storage. */
  name: z.string().min(1),
  rarity: z.string().min(1),
  rarityCode: z.string().min(1),
  faction: z.string().min(1),
  type: z.string().min(1),
  /** The item's REAL maximum enhancement, from master data. Per-item. */
  maxEnhancement: z.number().int().nonnegative(),
  /** Hull types that may equip this in a main / sub slot (allow-lists). */
  equippableMain: z.array(z.string()),
  equippableSub: z.array(z.string()),
  stats: z.array(ApiEquipmentStat),
  icons: z.array(z.string().url()),
  /** The user's physical copies of this item. */
  copies: z.array(ApiEquipmentCopy),
});
export type ApiEquipmentDetail = z.infer<typeof ApiEquipmentDetail>;

export const ApiAddCopiesRequest = z.object({
  enhancement: z.number().int().nonnegative(),
  /** How many identical copies to add at once. */
  count: z.number().int().positive().optional(),
});
export type ApiAddCopiesRequest = z.infer<typeof ApiAddCopiesRequest>;

export const ApiUpdateCopyRequest = z.object({
  enhancement: z.number().int().nonnegative(),
});
export type ApiUpdateCopyRequest = z.infer<typeof ApiUpdateCopyRequest>;

export const ApiEquipmentDetailResponse = z.object({
  equipment: ApiEquipmentDetail,
});
export type ApiEquipmentDetailResponse = z.infer<typeof ApiEquipmentDetailResponse>;
