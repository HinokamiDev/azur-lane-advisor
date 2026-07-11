import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { AccountError } from "../account/errors.ts";
import { parseObservationDate } from "../account/dates.ts";
import { JsonFileAccountStorage } from "../account/json-file-storage.ts";
import { loadMasterData, type MasterData, type MasterShipView } from "../account/master.ts";
import { AccountService } from "../account/service.ts";
import { resolveAccountPath } from "../account/storage.ts";
import type { DockShip, FieldChange, HistoryEntry } from "../account/schemas.ts";
import { AssetResolver } from "../assets/resolver.ts";
import { loadCatalog } from "../assets/loader.ts";
import { ASSETS_DIR_REL } from "../assets/schemas.ts";
import { factionDisplay, hullDisplay, rarityDisplay } from "../web-catalog/display.ts";
import {
  ApiConfirmRequest,
  ApiProgressRequest,
  type ApiAccountStatus,
  type ApiFieldChange,
  type ApiHistoryEntry,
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
      return 404;
    case "ship-already-in-dock":
      return 409;
    case "skill-not-on-ship":
    case "invalid-level":
    case "invalid-date":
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
