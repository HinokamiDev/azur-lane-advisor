import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { AccountError } from "../account/errors.ts";
import { parseObservationDate } from "../account/dates.ts";
import { JsonFileAccountStorage } from "../account/json-file-storage.ts";
import {
  loadMasterData,
  type MasterData,
  type MasterEquipmentView,
  type MasterShipView,
} from "../account/master.ts";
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
  ApiConfirmRequest,
  ApiProgressRequest,
  ApiUpdateCopyRequest,
  type ApiAccountStatus,
  type ApiEquipmentDetail,
  type ApiFieldChange,
  type ApiHistoryEntry,
  type ApiInventorySummary,
  type ApiShipDetail,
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
    return { status: 200, body: summarizeInventory(copies, true) };
  }

  /** GET /api/equipment/:id */
  async equipmentDetail(equipmentId: string): Promise<ApiResult> {
    const item = this.#requireMasterEquipment(equipmentId);
    const { service, storage } = this.#service();
    const copies = (await storage.exists()) ? await service.equipmentCopies(equipmentId) : [];
    return { status: 200, body: { equipment: this.#equipmentDetail(item, copies) } };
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

    const copies = await service.equipmentCopies(equipmentId);
    return { status: 200, body: { equipment: this.#equipmentDetail(item, copies) } };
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

    const updated = await service.updateEquipmentCopy(copyId, parsed.data.enhancement);
    const item = this.#requireMasterEquipment(updated.equipmentId);
    const copies = await service.equipmentCopies(updated.equipmentId);
    return { status: 200, body: { equipment: this.#equipmentDetail(item, copies) } };
  }

  /** DELETE /api/equipment/copies/:copyId — remove ONE exact copy. */
  async removeEquipmentCopy(copyId: string): Promise<ApiResult> {
    const { service, storage } = this.#service();
    if (!(await storage.exists())) {
      throw new AccountError("equipment-copy-not-found", "You have no equipment inventory yet.");
    }

    const removed = await service.removeEquipmentCopy(copyId);
    const item = this.#requireMasterEquipment(removed.equipmentId);
    const copies = await service.equipmentCopies(removed.equipmentId);
    return { status: 200, body: { equipment: this.#equipmentDetail(item, copies) } };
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
    copies: readonly EquipmentCopy[],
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
      return 404;
    case "ship-already-in-dock":
      return 409;
    case "skill-not-on-ship":
    case "invalid-level":
    case "invalid-date":
    case "invalid-enhancement":
    case "invalid-copy-count":
    case "ambiguous-ship":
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
  copies: readonly EquipmentCopy[],
  exists: boolean,
): ApiInventorySummary {
  const byEquipmentId: Record<string, EquipmentCopy[]> = {};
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
