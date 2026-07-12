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
  /**
   * Where this physical copy is equipped, or null when it is unassigned.
   * Declared lazily below (ApiCopyAssignment is defined further down) via
   * `assignment`, which the handler always populates.
   */
  assignment: z
    .object({
      shipId: z.string().min(1),
      slotId: z.string().min(1),
      shipName: z.string().nullable(),
      slotLabel: z.string().nullable(),
      slotPosition: z.number().int().nullable(),
    })
    .nullable()
    .default(null),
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

/* ---------------------------------------------------------------------------
 * Ship loadouts — one exact physical copy in one exact slot.
 * ------------------------------------------------------------------------- */

/** A real slot, derived from master `ship.equipmentSlots`. */
export const ApiSlot = z.object({
  slotId: z.string().min(1),
  position: z.number().int().positive(),
  role: z.enum(["weapon", "auxiliary"]),
  /** Canonical equipment type codes this slot accepts. */
  allowedTypes: z.array(z.string()),
  /** Display label derived from the canonical type codes — never a stored string. */
  label: z.string().min(1),
  /** Master's own slot efficiency. Display only; not a compatibility rule. */
  efficiency: z.number(),
});
export type ApiSlot = z.infer<typeof ApiSlot>;

/** Master display info for an equipped copy, resolved live. */
export const ApiEquippedItem = z.object({
  copyId: z.string().min(1),
  equipmentId: z.string().min(1),
  enhancement: z.number().int().nonnegative(),
  /** Null when the equipment no longer resolves in current master data. */
  name: z.string().nullable(),
  type: z.string().nullable(),
  rarity: z.string().nullable(),
  rarityCode: z.string().nullable(),
  icons: z.array(z.string().url()),
});
export type ApiEquippedItem = z.infer<typeof ApiEquippedItem>;

export const ApiLoadoutSlot = z.object({
  slot: ApiSlot,
  /** Null when the slot is empty. */
  equipped: ApiEquippedItem.nullable(),
});
export type ApiLoadoutSlot = z.infer<typeof ApiLoadoutSlot>;

/** A stored assignment that no longer resolves. Preserved, never deleted. */
export const ApiUnresolvedAssignment = z.object({
  copyId: z.string().min(1),
  shipId: z.string().min(1),
  slotId: z.string().min(1),
  problems: z.array(z.string()),
});
export type ApiUnresolvedAssignment = z.infer<typeof ApiUnresolvedAssignment>;

export const ApiShipLoadout = z.object({
  shipId: z.string().min(1),
  shipName: z.string().min(1),
  hull: z.string().min(1),
  /** Whether the ship is in the personal Dock. Equipment needs it to be. */
  inDock: z.boolean(),
  slots: z.array(ApiLoadoutSlot),
  unresolved: z.array(ApiUnresolvedAssignment),
});
export type ApiShipLoadout = z.infer<typeof ApiShipLoadout>;

export const ApiShipLoadoutResponse = z.object({ loadout: ApiShipLoadout });
export type ApiShipLoadoutResponse = z.infer<typeof ApiShipLoadoutResponse>;

/** One owned copy offered for a slot, with master display data resolved. */
export const ApiCandidateCopy = z.object({
  copyId: z.string().min(1),
  equipmentId: z.string().min(1),
  enhancement: z.number().int().nonnegative(),
  name: z.string().nullable(),
  type: z.string().nullable(),
  rarity: z.string().nullable(),
  rarityCode: z.string().nullable(),
  icons: z.array(z.string().url()),
});
export type ApiCandidateCopy = z.infer<typeof ApiCandidateCopy>;

export const ApiIncompatibleCopy = z.object({
  copy: ApiCandidateCopy,
  /** Structured reasons — preserved even when the UI only shows a count. */
  reasons: z.array(z.object({ reason: z.string().min(1), detail: z.string().min(1) })),
});
export type ApiIncompatibleCopy = z.infer<typeof ApiIncompatibleCopy>;

export const ApiSlotCandidates = z.object({
  shipId: z.string().min(1),
  slot: ApiSlot,
  compatible: z.array(ApiCandidateCopy),
  assignedElsewhere: z.array(ApiCandidateCopy),
  incompatible: z.array(ApiIncompatibleCopy),
});
export type ApiSlotCandidates = z.infer<typeof ApiSlotCandidates>;

export const ApiAssignRequest = z.object({ copyId: z.string().min(1) });
export type ApiAssignRequest = z.infer<typeof ApiAssignRequest>;

/** Where an owned copy is currently equipped. */
export const ApiCopyAssignment = z.object({
  shipId: z.string().min(1),
  slotId: z.string().min(1),
  /** Resolved from current master data. Null when the ship no longer resolves. */
  shipName: z.string().nullable(),
  slotLabel: z.string().nullable(),
  slotPosition: z.number().int().nullable(),
});
export type ApiCopyAssignment = z.infer<typeof ApiCopyAssignment>;
