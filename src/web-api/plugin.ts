import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { AccountError } from "../account/errors.ts";
import { AccountApi, clientMessage, statusForError } from "./handlers.ts";
import { API_BASE } from "./schemas.ts";

/** Small cap: these bodies are a level and a handful of skill levels. */
const MAX_BODY_BYTES = 64 * 1024;

type Next = (err?: unknown) => void;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  // Personal data must never be cached by the browser or an intermediary.
  res.setHeader("Cache-Control", "no-store");
  // Deliberately NO Access-Control-Allow-Origin: this API is same-origin only.
  res.end(payload);
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, message } });
}

/** Read a JSON body, rejecting anything oversized or malformed. */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) {
      throw new AccountError("invalid-level", "Request body is too large.");
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (raw === "") return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new AccountError("invalid-level", "Request body is not valid JSON.");
  }
}

/**
 * Same-origin local account API, served by the existing Vite process in both
 * `vite dev` and `vite preview`. No extra server dependency, no second terminal.
 *
 * It adapts HTTP onto the existing account domain and never reimplements it.
 */
export function accountApiPlugin(projectRoot: string): Plugin {
  const api = new AccountApi(projectRoot);

  const middleware = (req: IncomingMessage, res: ServerResponse, next: Next): void => {
    const url = req.url ?? "";
    const path = url.split("?")[0] ?? "";
    if (!path.startsWith(`${API_BASE}/`)) {
      next();
      return;
    }

    void handle(req, res, path).catch((err: unknown) => {
      if (err instanceof AccountError) {
        sendError(res, statusForError(err.code), err.code, clientMessage(err));
        return;
      }
      // Never leak a stack trace or filesystem contents to the browser.
      // eslint-disable-next-line no-console
      console.error("[account-api]", err);
      sendError(res, 500, "internal", "The local account API failed. See the terminal for details.");
    });
  };

  async function handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const method = req.method ?? "GET";

    if (path === `${API_BASE}/account` && method === "GET") {
      const r = await api.accountStatus();
      sendJson(res, r.status, r.body);
      return;
    }

    const detail = /^\/api\/ships\/([^/]+)$/.exec(path);
    if (detail && method === "GET") {
      const r = await api.shipDetail(decodeURIComponent(detail[1]!));
      sendJson(res, r.status, r.body);
      return;
    }

    const progress = /^\/api\/ships\/([^/]+)\/progress$/.exec(path);
    if (progress && method === "POST") {
      const r = await api.saveProgress(decodeURIComponent(progress[1]!), await readJsonBody(req));
      sendJson(res, r.status, r.body);
      return;
    }

    const confirm = /^\/api\/ships\/([^/]+)\/confirm$/.exec(path);
    if (confirm && method === "POST") {
      const r = await api.confirm(decodeURIComponent(confirm[1]!), await readJsonBody(req));
      sendJson(res, r.status, r.body);
      return;
    }

    // ---- ship loadouts ----

    const loadout = /^\/api\/ships\/([^/]+)\/loadout$/.exec(path);
    if (loadout && method === "GET") {
      const r = await api.shipLoadout(decodeURIComponent(loadout[1]!));
      sendJson(res, r.status, r.body);
      return;
    }

    const candidates = /^\/api\/ships\/([^/]+)\/slots\/([^/]+)\/candidates$/.exec(path);
    if (candidates && method === "GET") {
      const r = await api.slotCandidates(
        decodeURIComponent(candidates[1]!),
        decodeURIComponent(candidates[2]!),
      );
      sendJson(res, r.status, r.body);
      return;
    }

    const assign = /^\/api\/ships\/([^/]+)\/slots\/([^/]+)\/assign$/.exec(path);
    if (assign && method === "POST") {
      const r = await api.assignEquipment(
        decodeURIComponent(assign[1]!),
        decodeURIComponent(assign[2]!),
        await readJsonBody(req),
      );
      sendJson(res, r.status, r.body);
      return;
    }

    const slot = /^\/api\/ships\/([^/]+)\/slots\/([^/]+)$/.exec(path);
    if (slot && method === "DELETE") {
      const r = await api.unassignSlot(decodeURIComponent(slot[1]!), decodeURIComponent(slot[2]!));
      sendJson(res, r.status, r.body);
      return;
    }

    // ---- advisor v0 (READ-ONLY) ----
    //
    // GET only. Reading advice must never have a side effect on the account it
    // is advising about. The collection route is an exact match and the detail
    // route carries an extra segment, so neither can shadow the other.

    if (path === `${API_BASE}/advisor/fleets` && method === "GET") {
      const r = await api.advisorFleets();
      sendJson(res, r.status, r.body);
      return;
    }

    const advisorFleet = /^\/api\/advisor\/fleets\/([^/]+)$/.exec(path);
    if (advisorFleet && method === "GET") {
      const r = await api.advisorFleet(decodeURIComponent(advisorFleet[1]!));
      sendJson(res, r.status, r.body);
      return;
    }

    // ---- saved fleets ----
    //
    // Ordered most-specific first. The collection route is an exact match, and
    // the position routes carry extra segments, so none of these can shadow
    // `/api/fleets/:fleetId`.

    if (path === `${API_BASE}/fleets` && method === "GET") {
      const r = await api.listFleets();
      sendJson(res, r.status, r.body);
      return;
    }

    if (path === `${API_BASE}/fleets` && method === "POST") {
      const r = await api.createFleet(await readJsonBody(req));
      sendJson(res, r.status, r.body);
      return;
    }

    const fleetCandidates = /^\/api\/fleets\/([^/]+)\/positions\/([^/]+)\/candidates$/.exec(path);
    if (fleetCandidates && method === "GET") {
      const r = await api.fleetCandidates(
        decodeURIComponent(fleetCandidates[1]!),
        decodeURIComponent(fleetCandidates[2]!),
      );
      sendJson(res, r.status, r.body);
      return;
    }

    const fleetPosition = /^\/api\/fleets\/([^/]+)\/positions\/([^/]+)$/.exec(path);
    if (fleetPosition && method === "POST") {
      const r = await api.assignShipToPosition(
        decodeURIComponent(fleetPosition[1]!),
        decodeURIComponent(fleetPosition[2]!),
        await readJsonBody(req),
      );
      sendJson(res, r.status, r.body);
      return;
    }
    if (fleetPosition && method === "DELETE") {
      const r = await api.removeShipFromPosition(
        decodeURIComponent(fleetPosition[1]!),
        decodeURIComponent(fleetPosition[2]!),
      );
      sendJson(res, r.status, r.body);
      return;
    }

    const fleet = /^\/api\/fleets\/([^/]+)$/.exec(path);
    if (fleet && method === "GET") {
      const r = await api.fleetDetail(decodeURIComponent(fleet[1]!));
      sendJson(res, r.status, r.body);
      return;
    }
    if (fleet && method === "PATCH") {
      const r = await api.renameFleet(decodeURIComponent(fleet[1]!), await readJsonBody(req));
      sendJson(res, r.status, r.body);
      return;
    }
    if (fleet && method === "DELETE") {
      const r = await api.deleteFleet(decodeURIComponent(fleet[1]!));
      sendJson(res, r.status, r.body);
      return;
    }

    // ---- equipment inventory ----

    if (path === `${API_BASE}/equipment/inventory` && method === "GET") {
      const r = await api.inventory();
      sendJson(res, r.status, r.body);
      return;
    }

    // Matched BEFORE /equipment/:id so a copy id can never be read as an
    // equipment id.
    const copy = /^\/api\/equipment\/copies\/([^/]+)$/.exec(path);
    if (copy) {
      const copyId = decodeURIComponent(copy[1]!);
      if (method === "PATCH") {
        const r = await api.updateEquipmentCopy(copyId, await readJsonBody(req));
        sendJson(res, r.status, r.body);
        return;
      }
      if (method === "DELETE") {
        const r = await api.removeEquipmentCopy(copyId);
        sendJson(res, r.status, r.body);
        return;
      }
    }

    const copies = /^\/api\/equipment\/([^/]+)\/copies$/.exec(path);
    if (copies && method === "POST") {
      const r = await api.addEquipmentCopies(
        decodeURIComponent(copies[1]!),
        await readJsonBody(req),
      );
      sendJson(res, r.status, r.body);
      return;
    }

    const equipment = /^\/api\/equipment\/([^/]+)$/.exec(path);
    if (equipment && method === "GET") {
      const r = await api.equipmentDetail(decodeURIComponent(equipment[1]!));
      sendJson(res, r.status, r.body);
      return;
    }

    sendError(res, 404, "not-found", `No such endpoint: ${method} ${path}`);
  }

  return {
    name: "azur-lane-advisor:account-api",
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}
