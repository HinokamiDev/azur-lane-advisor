import {
  ApiFleetCandidates,
  ApiFleetDetailResponse,
  ApiFleetListResponse,
  type ApiAssignShipRequest,
  type ApiCreateFleetRequest,
  type ApiRenameFleetRequest,
} from "../../../src/web-api/schemas.ts";
import { request } from "./request.ts";

/**
 * Saved fleets, read and written through the existing local API.
 *
 * This module carries NO rules. Which ship may stand where, what counts as
 * complete, and why a placement was refused are all decided by the server
 * (`src/fleet/formation.ts` + `src/account/service.ts`). The browser only asks.
 */

export function fetchFleets(): Promise<ApiFleetListResponse> {
  return request("/fleets", ApiFleetListResponse);
}

export function fetchFleet(fleetId: string): Promise<ApiFleetDetailResponse> {
  return request(`/fleets/${encodeURIComponent(fleetId)}`, ApiFleetDetailResponse);
}

/** A blank name is allowed: the server assigns the first free `Fleet N`. */
export function createFleet(body: ApiCreateFleetRequest): Promise<ApiFleetDetailResponse> {
  return request("/fleets", ApiFleetDetailResponse, { method: "POST", body });
}

export function renameFleet(
  fleetId: string,
  body: ApiRenameFleetRequest,
): Promise<ApiFleetDetailResponse> {
  return request(`/fleets/${encodeURIComponent(fleetId)}`, ApiFleetDetailResponse, {
    method: "PATCH",
    body,
  });
}

export function deleteFleet(fleetId: string): Promise<ApiFleetListResponse> {
  return request(`/fleets/${encodeURIComponent(fleetId)}`, ApiFleetListResponse, {
    method: "DELETE",
  });
}

/** The server decides which Dock ships are eligible — never the browser. */
export function fetchCandidates(fleetId: string, positionId: string): Promise<ApiFleetCandidates> {
  return request(
    `/fleets/${encodeURIComponent(fleetId)}/positions/${encodeURIComponent(positionId)}/candidates`,
    ApiFleetCandidates,
  );
}

export function assignShip(
  fleetId: string,
  positionId: string,
  body: ApiAssignShipRequest,
): Promise<ApiFleetDetailResponse> {
  return request(
    `/fleets/${encodeURIComponent(fleetId)}/positions/${encodeURIComponent(positionId)}`,
    ApiFleetDetailResponse,
    { method: "POST", body },
  );
}

/** Clears ONLY this position. There is no change/swap flow: remove, then assign. */
export function removeShip(fleetId: string, positionId: string): Promise<ApiFleetDetailResponse> {
  return request(
    `/fleets/${encodeURIComponent(fleetId)}/positions/${encodeURIComponent(positionId)}`,
    ApiFleetDetailResponse,
    { method: "DELETE" },
  );
}
