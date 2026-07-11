import {
  API_BASE,
  ApiAccountStatus,
  ApiConfirmResponse,
  ApiErrorBody,
  ApiProgressResponse,
  ApiShipDetail,
  type ApiConfirmRequest,
  type ApiProgressRequest,
} from "../../../src/web-api/schemas.ts";
import type { z } from "zod";

/** A failure the UI can show without leaking anything sensitive. */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

/** Every response is validated before the UI is allowed to touch it. */
async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  init?: { method: string; body: unknown },
): Promise<T> {
  const requestInit: RequestInit =
    init === undefined
      ? { method: "GET" }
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

export function fetchAccountStatus(): Promise<ApiAccountStatus> {
  return request("/account", ApiAccountStatus);
}

export function fetchShipDetail(shipId: string): Promise<ApiShipDetail> {
  return request(`/ships/${encodeURIComponent(shipId)}`, ApiShipDetail);
}

export function saveProgress(
  shipId: string,
  body: ApiProgressRequest,
): Promise<ApiProgressResponse> {
  return request(`/ships/${encodeURIComponent(shipId)}/progress`, ApiProgressResponse, {
    method: "POST",
    body,
  });
}

export function confirmUnchanged(
  shipId: string,
  body: ApiConfirmRequest,
): Promise<ApiConfirmResponse> {
  return request(`/ships/${encodeURIComponent(shipId)}/confirm`, ApiConfirmResponse, {
    method: "POST",
    body,
  });
}
