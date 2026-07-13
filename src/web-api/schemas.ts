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

/* ---------------------------------------------------------------------------
 * Saved fleets — manual surface fleet templates.
 *
 * Responses resolve display data (name, level, hull, portraits, loadout count)
 * from CURRENT master + Dock data. NONE of it is stored in the account file,
 * which holds only ids and timestamps.
 * ------------------------------------------------------------------------- */

export const ApiFleetStatusCode = z.enum(["empty", "incomplete", "complete", "needs-attention"]);
export type ApiFleetStatusCode = z.infer<typeof ApiFleetStatusCode>;

/** Structural only. Never a judgement of quality. */
export const ApiFleetStatus = z.object({
  filledPositions: z.number().int().nonnegative(),
  emptyPositions: z.number().int().nonnegative(),
  mainCount: z.number().int().nonnegative(),
  vanguardCount: z.number().int().nonnegative(),
  flagshipPresent: z.boolean(),
  complete: z.boolean(),
  valid: z.boolean(),
  unresolvedCount: z.number().int().nonnegative(),
  status: ApiFleetStatusCode,
});
export type ApiFleetStatus = z.infer<typeof ApiFleetStatus>;

export const ApiFleetSummary = z.object({
  fleetId: z.string().min(1),
  name: z.string().min(1),
  status: ApiFleetStatus,
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type ApiFleetSummary = z.infer<typeof ApiFleetSummary>;

export const ApiFleetListResponse = z.object({ fleets: z.array(ApiFleetSummary) });
export type ApiFleetListResponse = z.infer<typeof ApiFleetListResponse>;

/** One canonical position, from `src/fleet/formation.ts`. */
export const ApiFleetPosition = z.object({
  positionId: z.string().min(1),
  order: z.number().int().positive(),
  side: z.enum(["main", "vanguard"]),
  isFlagship: z.boolean(),
  /** Derived from the canonical id — never a stored string. */
  label: z.string().min(1),
});
export type ApiFleetPosition = z.infer<typeof ApiFleetPosition>;

/** A Dock ship as a fleet member or candidate, resolved live. */
export const ApiFleetShip = z.object({
  shipId: z.string().min(1),
  /** Null when the ship no longer resolves in current master data. */
  name: z.string().nullable(),
  hull: z.string().nullable(),
  formationSide: z.string().nullable(),
  rarity: z.string().nullable(),
  /** Null when the ship is not (or no longer) in the Dock. */
  level: z.number().int().nullable(),
  inDock: z.boolean(),
  /** How many equipment copies are equipped on this ship right now. */
  equippedCount: z.number().int().nonnegative(),
  portraits: z.array(z.string().url()),
});
export type ApiFleetShip = z.infer<typeof ApiFleetShip>;

export const ApiFleetSlot = z.object({
  position: ApiFleetPosition,
  /** Null when the position is empty. */
  ship: ApiFleetShip.nullable(),
});
export type ApiFleetSlot = z.infer<typeof ApiFleetSlot>;

/** A stored member that no longer resolves. Preserved, never deleted. */
export const ApiUnresolvedFleetMember = z.object({
  positionId: z.string().min(1),
  shipId: z.string().min(1),
  problems: z.array(z.string()),
});
export type ApiUnresolvedFleetMember = z.infer<typeof ApiUnresolvedFleetMember>;

export const ApiFleetDetail = z.object({
  fleetId: z.string().min(1),
  name: z.string().min(1),
  /** All six canonical positions, in deployment order — filled or not. */
  slots: z.array(ApiFleetSlot),
  unresolved: z.array(ApiUnresolvedFleetMember),
  status: ApiFleetStatus,
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type ApiFleetDetail = z.infer<typeof ApiFleetDetail>;

export const ApiFleetDetailResponse = z.object({ fleet: ApiFleetDetail });
export type ApiFleetDetailResponse = z.infer<typeof ApiFleetDetailResponse>;

export const ApiIncompatibleFleetShip = z.object({
  ship: ApiFleetShip,
  /** Structured reasons — preserved even when a UI only shows a count. */
  reasons: z.array(z.object({ reason: z.string().min(1), detail: z.string().min(1) })),
});
export type ApiIncompatibleFleetShip = z.infer<typeof ApiIncompatibleFleetShip>;

export const ApiFleetCandidates = z.object({
  fleetId: z.string().min(1),
  position: ApiFleetPosition,
  /** Ordered by level desc, then English name, then canonical id. */
  compatible: z.array(ApiFleetShip),
  /** Eligible, but already standing elsewhere in THIS fleet. */
  alreadyUsed: z.array(ApiFleetShip),
  incompatible: z.array(ApiIncompatibleFleetShip),
});
export type ApiFleetCandidates = z.infer<typeof ApiFleetCandidates>;

/**
 * The API's own bound on a fleet name.
 *
 * Declared here rather than imported from `src/account/schemas.ts` because this
 * module is one of the two the BROWSER loads, and the browser must never reach
 * into the account internals. A test asserts the two constants cannot drift.
 */
export const MAX_FLEET_NAME_LENGTH = 60;

/** Name is optional on create: a blank one gets the first free `Fleet N`. */
export const ApiCreateFleetRequest = z.object({
  name: z.string().optional(),
});
export type ApiCreateFleetRequest = z.infer<typeof ApiCreateFleetRequest>;

export const ApiRenameFleetRequest = z.object({
  name: z.string(),
});
export type ApiRenameFleetRequest = z.infer<typeof ApiRenameFleetRequest>;

export const ApiAssignShipRequest = z.object({
  shipId: z.string().min(1),
});
export type ApiAssignShipRequest = z.infer<typeof ApiAssignShipRequest>;

/* ---------------------------------------------------------------------------
 * Advisor v0 — READ-ONLY.
 *
 * Everything here is DERIVED at request time from master data plus the account
 * document. Nothing in this shape is stored in the account file, and no advisor
 * endpoint writes.
 * ------------------------------------------------------------------------- */

export const ApiAdvisorConfidence = z.enum(["high", "medium", "low", "unknown"]);
export type ApiAdvisorConfidence = z.infer<typeof ApiAdvisorConfidence>;

export const ApiAdvisorWarning = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
});
export type ApiAdvisorWarning = z.infer<typeof ApiAdvisorWarning>;

/** The score in visible parts. Never one opaque number. */
export const ApiAdvisorScoreBreakdown = z.object({
  compatibilityScore: z.number(),
  levelScore: z.number(),
  appliedStatScore: z.number(),
  loadoutScore: z.number(),
  selfBuffScore: z.number(),
  supportBuffScore: z.number(),
  receivedBuffScore: z.number(),
  coverageConfidence: ApiAdvisorConfidence,
  totalScore: z.number(),
});
export type ApiAdvisorScoreBreakdown = z.infer<typeof ApiAdvisorScoreBreakdown>;

export const ApiAdvisorLoadoutSummary = z.object({
  equippedSlots: z.number().int().nonnegative(),
  totalSlots: z.number().int().nonnegative(),
  enhancements: z.array(z.number().int().nonnegative()),
});
export type ApiAdvisorLoadoutSummary = z.infer<typeof ApiAdvisorLoadoutSummary>;

export const ApiAdvisorCandidate = z.object({
  shipId: z.string().min(1),
  name: z.string().min(1),
  hullType: z.string().min(1),
  formationSide: z.string().min(1),
  level: z.number().int().nullable(),
  /** The applied state the score was computed from. v0 always ASSUMES these. */
  retrofitMode: z.enum(["none", "full"]),
  limitBreakStage: z.string().min(1),
  /**
   * What the scored stats ARE. `limit-break-stage` means they are the stage's
   * own stats, NOT projected to the ship's level — no local source states the
   * growth formula, so no projection is performed.
   */
  statBasis: z.enum(["limit-break-stage", "level-projected"]),
  loadoutSummary: ApiAdvisorLoadoutSummary,
  scoreBreakdown: ApiAdvisorScoreBreakdown,
  totalScore: z.number(),
  confidence: ApiAdvisorConfidence,
  /** Why this candidate appears. Never empty. */
  explanation: z.array(z.string()),
  warnings: z.array(ApiAdvisorWarning),
});
export type ApiAdvisorCandidate = z.infer<typeof ApiAdvisorCandidate>;

export const ApiAdvisorPosition = z.object({
  positionId: z.string().min(1),
  side: z.enum(["main", "vanguard"]),
  isFlagship: z.boolean(),
  assigned: ApiAdvisorCandidate.nullable(),
  /** THE recommendation. Globally unique across the fleet analysis. */
  primaryCandidate: ApiAdvisorCandidate.nullable(),
  /** Runners-up. Never collide with any position's primary. */
  alternativeCandidates: z.array(ApiAdvisorCandidate),
  warnings: z.array(ApiAdvisorWarning),
});
export type ApiAdvisorPosition = z.infer<typeof ApiAdvisorPosition>;

export const ApiAdvisorFleet = z.object({
  fleetId: z.string().min(1),
  name: z.string().min(1),
  status: z.string().min(1),
  filledPositions: z.number().int().nonnegative(),
  missingPositions: z.array(z.string()),
  unresolvedMembers: z.array(z.string()),
  positionAnalyses: z.array(ApiAdvisorPosition),
  fleetWarnings: z.array(ApiAdvisorWarning),
  /** The assumptions v0 made, stated plainly rather than hidden in the score. */
  assumptions: z.array(z.string()),
});
export type ApiAdvisorFleet = z.infer<typeof ApiAdvisorFleet>;

export const ApiAdvisorFleetListResponse = z.object({ fleets: z.array(ApiAdvisorFleet) });
export type ApiAdvisorFleetListResponse = z.infer<typeof ApiAdvisorFleetListResponse>;

export const ApiAdvisorFleetDetailResponse = z.object({ advisor: ApiAdvisorFleet });
export type ApiAdvisorFleetDetailResponse = z.infer<typeof ApiAdvisorFleetDetailResponse>;
