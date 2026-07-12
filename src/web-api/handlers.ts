import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { AccountError } from "../account/errors.ts";
import { parseObservationDate } from "../account/dates.ts";
import { JsonFileAccountStorage } from "../account/json-file-storage.ts";
import {
  loadMasterData,
  type MasterData,
  type MasterEquipmentView,
  type MasterShipSlot,
  type MasterShipView,
} from "../account/master.ts";
import { slotLabel } from "../account/compatibility.ts";
import { AccountService } from "../account/service.ts";
import { resolveAccountPath } from "../account/storage.ts";
import type { DockShip, EquipmentCopy, FieldChange, HistoryEntry } from "../account/schemas.ts";
import { AssetResolver } from "../assets/resolver.ts";
import { loadCatalog } from "../assets/loader.ts";
import { ASSETS_DIR_REL } from "../assets/schemas.ts";
import {
  equipmentTypeDisplay,
  factionDisplay,
  hullDisplay,
  rarityDisplay,
  statDisplay,
} from "../web-catalog/display.ts";
import {
  ApiAddCopiesRequest,
  ApiAssignRequest,
  ApiConfirmRequest,
  ApiProgressRequest,
  ApiUpdateCopyRequest,
  type ApiAccountStatus,
  type ApiCandidateCopy,
  type ApiCopyAssignment,
  type ApiEquipmentCopy,
  type ApiEquipmentDetail,
  type ApiFieldChange,
  type ApiHistoryEntry,
  type ApiInventorySummary,
  type ApiShipDetail,
  type ApiShipLoadout,
  type ApiSlot,
  type ApiSlotCandidates,
} from "./schemas.ts";

export interface ApiResult {
  readonly status: number;
  readonly body: unknown;
}

/** How many history entries the panel shows. */
const HISTORY_LIMIT = 8;

/**
 * Adapts HTTP to the EXISTING account domain.
 *
 * This layer owns no rules: validation, diffing, history, timestamps and atomic
 * storage all stay in src/account/. It only translates request -> service call
 * -> JSON, and maps AccountError codes onto status codes.
 */
export class AccountApi {
  readonly #projectRoot: string;
  #master: MasterData | null = null;
  #resolver: AssetResolver | null = null;

  constructor(projectRoot: string) {
    this.#projectRoot = projectRoot;
  }

  /** Master data and the asset catalog are immutable per process — load once. */
  #masterData(): MasterData {
    return (this.#master ??= loadMasterData(this.#projectRoot));
  }

  #assets(): AssetResolver | null {
    if (this.#resolver === null) {
      try {
        this.#resolver = new AssetResolver(loadCatalog(resolve(this.#projectRoot, ASSETS_DIR_REL)));
      } catch {
        // Asset catalog is optional for the account API: skills simply get no icons.
        return null;
      }
    }
    return this.#resolver;
  }

  /** A fresh service per request, so AZUR_LANE_ACCOUNT_PATH is always honoured. */
  #service(): { service: AccountService; storage: JsonFileAccountStorage } {
    const storage = new JsonFileAccountStorage(resolveAccountPath(this.#projectRoot));
    const service = new AccountService({
      storage,
      master: this.#masterData(),
      now: () => new Date(),
      newId: randomUUID,
    });
    return { service, storage };
  }

  /** GET /api/account — a missing account file is a normal, successful response. */
  async accountStatus(): Promise<ApiResult> {
    const { service, storage } = this.#service();
    if (!(await storage.exists())) {
      const body: ApiAccountStatus = { exists: false, shipCount: 0, ships: [] };
      return { status: 200, body };
    }

    const ships = await service.list();
    const body: ApiAccountStatus = {
      exists: true,
      shipCount: ships.length,
      // Canonical identity + personal values only. No master data is copied out.
      ships: ships.map((s) => ({
        shipId: s.shipId,
        level: s.level,
        observedAt: s.observedAt,
        lastConfirmedAt: s.lastConfirmedAt,
      })),
    };
    return { status: 200, body };
  }

  /** GET /api/ships/:id */
  async shipDetail(shipId: string): Promise<ApiResult> {
    const ship = this.#masterData().getShip(shipId);
    if (ship === null) {
      throw new AccountError("ship-not-found", `Ship ${shipId} is not in current master data.`);
    }
    const { service, storage } = this.#service();
    const dock = (await storage.exists()) ? await service.get(shipId) : null;
    return { status: 200, body: this.#detail(ship, dock) };
  }

  /**
   * POST /api/ships/:id/progress — add the ship if new, otherwise update it.
   * Initialises the account file on first write, so the CLI is never a prerequisite.
   */
  async saveProgress(shipId: string, rawBody: unknown): Promise<ApiResult> {
    const parsed = ApiProgressRequest.safeParse(rawBody);
    if (!parsed.success) {
      throw new AccountError("invalid-level", "The request body is not a valid progress update.");
    }

    const ship = this.#masterData().getShip(shipId);
    if (ship === null) {
      throw new AccountError("ship-not-found", `Ship ${shipId} is not in current master data.`);
    }

    const { service, storage } = this.#service();
    // First web write initialises the account. init() never overwrites an existing one.
    await service.init();

    const progress = {
      level: parsed.data.level,
      skills: parsed.data.skills,
      observedAt: parseObservationDate(parsed.data.observedAt, new Date()),
    };

    const existing = await service.get(shipId);
    const result =
      existing === null
        ? await service.addShip(shipId, progress)
        : await service.updateShip(shipId, progress);

    // `changed: false` means the domain wrote nothing — never fabricate an update.
    const outcome = !result.changed ? "unchanged" : existing === null ? "added" : "updated";

    const dock = await service.get(shipId);
    return {
      status: 200,
      body: {
        outcome,
        changes: result.changes.map((c) => this.#change(c, ship)),
        ship: this.#detail(ship, dock),
      },
    };
  }

  /** POST /api/ships/:id/confirm — reuses the domain's confirm operation verbatim. */
  async confirm(shipId: string, rawBody: unknown): Promise<ApiResult> {
    const parsed = ApiConfirmRequest.safeParse(rawBody);
    if (!parsed.success) {
      throw new AccountError("invalid-date", "The request body is not a valid confirmation.");
    }

    const ship = this.#masterData().getShip(shipId);
    if (ship === null) {
      throw new AccountError("ship-not-found", `Ship ${shipId} is not in current master data.`);
    }

    const { service, storage } = this.#service();
    if (!(await storage.exists())) {
      throw new AccountError("ship-not-in-dock", `${ship.name} is not in your Dock yet.`);
    }

    const observedAt = parseObservationDate(parsed.data.observedAt, new Date());
    const dock = await service.confirmShip(shipId, observedAt);
    return { status: 200, body: { ship: this.#detail(ship, dock) } };
  }

  // ---------- equipment inventory ----------

  /** GET /api/equipment/inventory — zero copies is a normal, successful response. */
  async inventory(): Promise<ApiResult> {
    const { service, storage } = this.#service();
    if (!(await storage.exists())) {
      const empty: ApiInventorySummary = {
        exists: false,
        totalCopies: 0,
        distinctEquipment: 0,
        byEquipmentId: {},
      };
      return { status: 200, body: empty };
    }

    const copies = await service.listEquipmentCopies();
    const assignments = await service.listAssignments();
    const withStatus = copies.map((c) => this.#copyWithAssignment(c, assignments));
    return { status: 200, body: summarizeInventory(withStatus, true) };
  }

  /** GET /api/equipment/:id */
  async equipmentDetail(equipmentId: string): Promise<ApiResult> {
    const item = this.#requireMasterEquipment(equipmentId);
    const { service, storage } = this.#service();
    if (!(await storage.exists())) {
      return { status: 200, body: { equipment: this.#equipmentDetail(item, []) } };
    }
    const copies = await service.equipmentCopies(equipmentId);
    const assignments = await service.listAssignments();
    return {
      status: 200,
      body: {
        equipment: this.#equipmentDetail(
          item,
          copies.map((c) => this.#copyWithAssignment(c, assignments)),
        ),
      },
    };
  }

  async #detailWithCopies(service: AccountService, item: MasterEquipmentView): Promise<ApiResult> {
    const copies = await service.equipmentCopies(item.id);
    const assignments = await service.listAssignments();
    return {
      status: 200,
      body: {
        equipment: this.#equipmentDetail(
          item,
          copies.map((c) => this.#copyWithAssignment(c, assignments)),
        ),
      },
    };
  }

  /** Resolve where a physical copy is equipped. Names come from CURRENT master data. */
  #copyWithAssignment(
    copy: EquipmentCopy,
    assignments: readonly { copyId: string; shipId: string; slotId: string }[],
  ): ApiEquipmentCopy {
    const found = assignments.find((a) => a.copyId === copy.copyId);
    let assignment: ApiCopyAssignment | null = null;
    if (found !== undefined) {
      const ship = this.#masterData().getShip(found.shipId);
      const slot = ship?.slots.find((s) => s.slotId === found.slotId) ?? null;
      assignment = {
        shipId: found.shipId,
        slotId: found.slotId,
        shipName: ship?.name ?? null,
        slotLabel: slot === null ? null : slotLabel(slot, equipmentTypeDisplay),
        slotPosition: slot?.position ?? null,
      };
    }
    return { ...copy, assignment };
  }

  /**
   * POST /api/equipment/:id/copies — add one or more DISTINCT physical copies.
   * Initialises the account on first write, so the CLI is never a prerequisite.
   */
  async addEquipmentCopies(equipmentId: string, rawBody: unknown): Promise<ApiResult> {
    const parsed = ApiAddCopiesRequest.safeParse(rawBody);
    if (!parsed.success) {
      throw new AccountError("invalid-enhancement", "The request body is not a valid copy request.");
    }
    const item = this.#requireMasterEquipment(equipmentId);

    const { service } = this.#service();
    await service.init();
    await service.addEquipmentCopies(equipmentId, parsed.data.enhancement, parsed.data.count ?? 1);
    return this.#detailWithCopies(service, item);
  }

  /** PATCH /api/equipment/copies/:copyId — change ONE exact copy. */
  async updateEquipmentCopy(copyId: string, rawBody: unknown): Promise<ApiResult> {
    const parsed = ApiUpdateCopyRequest.safeParse(rawBody);
    if (!parsed.success) {
      throw new AccountError("invalid-enhancement", "The request body is not a valid copy update.");
    }

    const { service, storage } = this.#service();
    if (!(await storage.exists())) {
      throw new AccountError("equipment-copy-not-found", "You have no equipment inventory yet.");
    }

    // Editing enhancement remains valid while the copy is equipped.
    const updated = await service.updateEquipmentCopy(copyId, parsed.data.enhancement);
    return this.#detailWithCopies(service, this.#requireMasterEquipment(updated.equipmentId));
  }

  /** DELETE /api/equipment/copies/:copyId — remove ONE exact copy. */
  async removeEquipmentCopy(copyId: string): Promise<ApiResult> {
    const { service, storage } = this.#service();
    if (!(await storage.exists())) {
      throw new AccountError("equipment-copy-not-found", "You have no equipment inventory yet.");
    }

    // The domain rejects deleting an EQUIPPED copy — it must be unequipped first.
    const removed = await service.removeEquipmentCopy(copyId);
    return this.#detailWithCopies(service, this.#requireMasterEquipment(removed.equipmentId));
  }

  // ---------- ship loadouts ----------

  /** GET /api/ships/:id/loadout */
  async shipLoadout(shipId: string): Promise<ApiResult> {
    const { service, storage } = this.#service();
    const ship = this.#masterData().getShip(shipId);
    if (ship === null) {
      throw new AccountError("ship-not-found", `Ship ${shipId} is not in current master data.`);
    }

    // No account yet: the ship's real slots still resolve — they are master data.
    if (!(await storage.exists())) {
      const body: ApiShipLoadout = {
        shipId,
        shipName: ship.name,
        hull: hullDisplay(ship.hullType),
        inDock: false,
        slots: ship.slots.map((slot) => ({ slot: this.#slot(slot), equipped: null })),
        unresolved: [],
      };
      return { status: 200, body: { loadout: body } };
    }

    const loadout = await service.shipLoadout(shipId);
    const inDock = (await service.get(shipId)) !== null;

    const body: ApiShipLoadout = {
      shipId,
      shipName: ship.name,
      hull: hullDisplay(ship.hullType),
      inDock,
      slots: loadout.slots.map((s) => ({
        slot: this.#slot(s.slot),
        equipped:
          s.copy === null
            ? null
            : {
                copyId: s.copy.copyId,
                equipmentId: s.copy.equipmentId,
                enhancement: s.copy.enhancement,
                // Unresolved equipment keeps its identity rather than vanishing.
                name: s.equipment?.name ?? null,
                type: s.equipment === null ? null : equipmentTypeDisplay(s.equipment.type),
                rarity: s.equipment === null ? null : rarityDisplay(s.equipment.rarity),
                rarityCode: s.equipment?.rarity ?? null,
                icons: this.#assets()?.equipmentIcons(s.copy.equipmentId).map((c) => c.url) ?? [],
              },
      })),
      unresolved: loadout.unresolved.map((u) => ({
        copyId: u.assignment.copyId,
        shipId: u.assignment.shipId,
        slotId: u.assignment.slotId,
        problems: [...u.problems],
      })),
    };
    return { status: 200, body: { loadout: body } };
  }

  /** GET /api/ships/:id/slots/:slotId/candidates */
  async slotCandidates(shipId: string, slotId: string): Promise<ApiResult> {
    const ship = this.#masterData().getShip(shipId);
    if (ship === null) {
      throw new AccountError("ship-not-found", `Ship ${shipId} is not in current master data.`);
    }
    const slot = ship.slots.find((s) => s.slotId === slotId);
    if (slot === undefined) {
      throw new AccountError("assignment-not-found", `That slot does not exist on ${ship.name}.`);
    }

    const { service, storage } = this.#service();
    if (!(await storage.exists())) {
      const empty: ApiSlotCandidates = {
        shipId,
        slot: this.#slot(slot),
        compatible: [],
        assignedElsewhere: [],
        incompatible: [],
      };
      return { status: 200, body: empty };
    }

    const candidates = await service.candidatesForSlot(shipId, slotId);
    const body: ApiSlotCandidates = {
      shipId,
      slot: this.#slot(slot),
      compatible: candidates.compatible.map((c) => this.#candidate(c)),
      assignedElsewhere: candidates.assignedElsewhere.map((c) => this.#candidate(c)),
      // Reasons are preserved even if the UI only shows a count.
      incompatible: candidates.incompatible.map((i) => ({
        copy: this.#candidate(i.copy),
        reasons: i.result.reasons.map((r) => ({ reason: r.reason, detail: r.detail })),
      })),
    };
    return { status: 200, body };
  }

  /** POST /api/ships/:id/slots/:slotId/assign — the domain is the authority. */
  async assignEquipment(shipId: string, slotId: string, rawBody: unknown): Promise<ApiResult> {
    const parsed = ApiAssignRequest.safeParse(rawBody);
    if (!parsed.success) {
      throw new AccountError("incompatible-assignment", "The request body is not a valid assignment.");
    }

    const { service, storage } = this.#service();
    if (!(await storage.exists())) {
      throw new AccountError("ship-not-in-dock", "You have no Dock yet. Add the ship first.");
    }

    await service.assignEquipment(shipId, slotId, parsed.data.copyId);
    return this.shipLoadout(shipId);
  }

  /** DELETE /api/ships/:id/slots/:slotId — removes ONLY that slot's assignment. */
  async unassignSlot(shipId: string, slotId: string): Promise<ApiResult> {
    const { service, storage } = this.#service();
    if (!(await storage.exists())) {
      throw new AccountError("assignment-not-found", "That slot is already empty.");
    }
    await service.unassignSlot(shipId, slotId);
    return this.shipLoadout(shipId);
  }

  #slot(slot: MasterShipSlot): ApiSlot {
    return {
      slotId: slot.slotId,
      position: slot.position,
      role: slot.role,
      allowedTypes: [...slot.allowedTypes],
      // Derived from canonical type codes — never a stored display string.
      label: slotLabel(slot, equipmentTypeDisplay),
      efficiency: slot.efficiency,
    };
  }

  #candidate(copy: EquipmentCopy): ApiCandidateCopy {
    const item = this.#masterData().getEquipment(copy.equipmentId);
    return {
      copyId: copy.copyId,
      equipmentId: copy.equipmentId,
      enhancement: copy.enhancement,
      name: item?.name ?? null,
      type: item === null ? null : equipmentTypeDisplay(item.type),
      rarity: item === null ? null : rarityDisplay(item.rarity),
      rarityCode: item?.rarity ?? null,
      icons: this.#assets()?.equipmentIcons(copy.equipmentId).map((c) => c.url) ?? [],
    };
  }

  #requireMasterEquipment(equipmentId: string): MasterEquipmentView {
    const item = this.#masterData().getEquipment(equipmentId);
    if (item === null) {
      throw new AccountError(
        "equipment-not-found",
        `Equipment ${equipmentId} is not in current master data.`,
      );
    }
    return item;
  }

  #equipmentDetail(
    item: MasterEquipmentView,
    copies: readonly ApiEquipmentCopy[],
  ): ApiEquipmentDetail {
    const resolver = this.#assets();
    return {
      id: item.id,
      name: item.name,
      rarity: rarityDisplay(item.rarity),
      rarityCode: item.rarity,
      faction: factionDisplay(item.faction),
      type: equipmentTypeDisplay(item.type),
      maxEnhancement: item.maxEnhancement,
      equippableMain: item.equippableMain.map(hullDisplay),
      equippableSub: item.equippableSub.map(hullDisplay),
      stats: item.stats.map((s) => ({
        stat: s.stat,
        label: statDisplay(s.stat),
        base: s.base,
        max: s.max,
      })),
      icons: resolver?.equipmentIcons(item.id).map((c) => c.url) ?? [],
      copies: [...copies],
    };
  }

  #detail(ship: MasterShipView, dock: DockShip | null): ApiShipDetail {
    const resolver = this.#assets();
    const savedBySkill = new Map((dock?.skills ?? []).map((s) => [s.skillId, s.level]));

    return {
      id: ship.id,
      name: ship.name,
      faction: factionDisplay(ship.faction),
      hull: hullDisplay(ship.hullType),
      rarity: rarityDisplay(ship.rarity),
      rarityCode: ship.rarity,
      thumbnails: resolver?.shipThumbnails(ship.id).map((c) => c.url) ?? [],
      paintings: resolver?.shipPaintings(ship.id).map((c) => c.url) ?? [],
      skills: ship.skills.map((s) => ({
        id: s.id,
        name: s.name,
        maxLevel: s.maxLevel,
        icons: resolver?.skillIcons(s.id).map((c) => c.url) ?? [],
        savedLevel: savedBySkill.get(s.id) ?? null,
      })),
      dock:
        dock === null
          ? null
          : {
              level: dock.level,
              skills: [...dock.skills],
              addedAt: dock.addedAt,
              observedAt: dock.observedAt,
              recordedAt: dock.recordedAt,
              lastConfirmedAt: dock.lastConfirmedAt,
              history: dock.history
                .slice(-HISTORY_LIMIT)
                .reverse()
                .map((h) => this.#history(h, ship)),
            },
    };
  }

  #history(entry: HistoryEntry, ship: MasterShipView): ApiHistoryEntry {
    return {
      entryId: entry.entryId,
      kind: entry.kind,
      observedAt: entry.observedAt,
      recordedAt: entry.recordedAt,
      changes: entry.changes.map((c) => this.#change(c, ship)),
    };
  }

  /** Labels come from CURRENT master data; the account file stores only ids. */
  #change(change: FieldChange, ship: MasterShipView): ApiFieldChange {
    let label = "Level";
    if (change.field.startsWith("skill:")) {
      const skillId = change.field.slice("skill:".length);
      // An unresolved historical skill keeps its identity rather than vanishing.
      label = ship.skills.find((s) => s.id === skillId)?.name ?? `Skill ${skillId}`;
    }
    return { field: change.field, label, from: change.from, to: change.to };
  }
}

/**
 * Map domain errors onto client errors. Storage-level failures deliberately do
 * NOT leak their message: those contain absolute filesystem paths.
 */
export function statusForError(code: string): number {
  switch (code) {
    case "ship-not-found":
    case "ship-not-in-dock":
    case "equipment-not-found":
    case "equipment-copy-not-found":
    case "assignment-not-found":
      return 404;
    case "ship-already-in-dock":
    case "copy-is-equipped":
      return 409;
    case "skill-not-on-ship":
    case "invalid-level":
    case "invalid-date":
    case "invalid-enhancement":
    case "invalid-copy-count":
    case "ambiguous-ship":
    case "incompatible-assignment":
      return 400;
    case "malformed-account-file":
    case "unsupported-schema-version":
      return 422;
    case "write-failed":
      return 500;
    default:
      return 500;
  }
}

/** Safe, path-free messages for the errors whose own text names the account file. */
const SAFE_MESSAGES: Readonly<Record<string, string>> = {
  "malformed-account-file":
    "Your local account file could not be read. It was left untouched — fix or remove it, then reload.",
  "unsupported-schema-version":
    "Your local account file was written by a newer version of this app. It was left untouched.",
  "account-not-found": "No local account file exists yet.",
  "write-failed": "Could not save to your local account file. Your previous data is unchanged.",
};

export function clientMessage(err: AccountError): string {
  return SAFE_MESSAGES[err.code] ?? err.message;
}

/** Group physical copies by canonical equipment id. Personal values only. */
export function summarizeInventory(
  copies: readonly ApiEquipmentCopy[],
  exists: boolean,
): ApiInventorySummary {
  const byEquipmentId: Record<string, ApiEquipmentCopy[]> = {};
  for (const copy of copies) {
    (byEquipmentId[copy.equipmentId] ??= []).push(copy);
  }
  return {
    exists,
    totalCopies: copies.length,
    distinctEquipment: Object.keys(byEquipmentId).length,
    byEquipmentId,
  };
}
