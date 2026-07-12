import {
  API_BASE,
  ApiEquipmentDetailResponse,
  ApiInventorySummary,
  ApiErrorBody,
  ApiShipLoadoutResponse,
  ApiSlotCandidates,
  type ApiAddCopiesRequest,
  type ApiAssignRequest,
  type ApiUpdateCopyRequest,
} from "../../../src/web-api/schemas.ts";
import { ApiError } from "./api.ts";
import type { z } from "zod";

/** Every response is validated before the UI is allowed to touch it. */
async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  init?: { method: string; body?: unknown },
): Promise<T> {
  const requestInit: RequestInit =
    init === undefined
      ? { method: "GET" }
      : init.body === undefined
        ? { method: init.method }
        : {
            method: init.method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(init.body),
          };

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, requestInit);
  } catch {
    throw new ApiError("offline", "Could not reach the local account API.", 0);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError("malformed", "The local account API returned an invalid response.", response.status);
  }

  if (!response.ok) {
    const parsed = ApiErrorBody.safeParse(payload);
    throw new ApiError(
      parsed.success ? parsed.data.error.code : "unknown",
      parsed.success ? parsed.data.error.message : "The local account API returned an error.",
      response.status,
    );
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiError("malformed", "The local account API returned an unexpected shape.", response.status);
  }
  return parsed.data;
}

export function fetchInventory(): Promise<ApiInventorySummary> {
  return request("/equipment/inventory", ApiInventorySummary);
}

export function fetchEquipmentDetail(equipmentId: string): Promise<ApiEquipmentDetailResponse> {
  return request(`/equipment/${encodeURIComponent(equipmentId)}`, ApiEquipmentDetailResponse);
}

/** Adds `count` DISTINCT physical copies, each with its own stable copy id. */
export function addEquipmentCopies(
  equipmentId: string,
  body: ApiAddCopiesRequest,
): Promise<ApiEquipmentDetailResponse> {
  return request(
    `/equipment/${encodeURIComponent(equipmentId)}/copies`,
    ApiEquipmentDetailResponse,
    { method: "POST", body },
  );
}

/** Changes ONE exact copy. Siblings are untouched. */
export function updateEquipmentCopy(
  copyId: string,
  body: ApiUpdateCopyRequest,
): Promise<ApiEquipmentDetailResponse> {
  return request(`/equipment/copies/${encodeURIComponent(copyId)}`, ApiEquipmentDetailResponse, {
    method: "PATCH",
    body,
  });
}

/** Removes ONE exact copy, by its stable copy id. */
export function removeEquipmentCopy(copyId: string): Promise<ApiEquipmentDetailResponse> {
  return request(`/equipment/copies/${encodeURIComponent(copyId)}`, ApiEquipmentDetailResponse, {
    method: "DELETE",
  });
}

/* ---------------------------------------------------------------------------
 * Ship loadouts.
 * ------------------------------------------------------------------------- */

export function fetchShipLoadout(shipId: string): Promise<ApiShipLoadoutResponse> {
  return request(`/ships/${encodeURIComponent(shipId)}/loadout`, ApiShipLoadoutResponse);
}

export function fetchSlotCandidates(shipId: string, slotId: string): Promise<ApiSlotCandidates> {
  return request(
    `/ships/${encodeURIComponent(shipId)}/slots/${encodeURIComponent(slotId)}/candidates`,
    ApiSlotCandidates,
  );
}

/** Assign ONE exact physical copy to ONE exact slot. */
export function assignEquipment(
  shipId: string,
  slotId: string,
  body: ApiAssignRequest,
): Promise<ApiShipLoadoutResponse> {
  return request(
    `/ships/${encodeURIComponent(shipId)}/slots/${encodeURIComponent(slotId)}/assign`,
    ApiShipLoadoutResponse,
    { method: "POST", body },
  );
}

/** Remove ONLY this slot's assignment. */
export function unassignSlot(shipId: string, slotId: string): Promise<ApiShipLoadoutResponse> {
  return request(
    `/ships/${encodeURIComponent(shipId)}/slots/${encodeURIComponent(slotId)}`,
    ApiShipLoadoutResponse,
    { method: "DELETE" },
  );
}
