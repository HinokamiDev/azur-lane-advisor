import { API_BASE, ApiErrorBody } from "../../../src/web-api/schemas.ts";
import { ApiError } from "./api.ts";
import type { z } from "zod";

/**
 * The one place the browser talks to the local account API.
 *
 * Every response is validated against the SAME Zod schema the server builds it
 * from, before the UI is allowed to touch it — a shape the UI does not expect is
 * an error, not a render-time crash.
 */
export async function request<T>(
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
    throw new ApiError(
      "malformed",
      "The local account API returned an invalid response.",
      response.status,
    );
  }

  if (!response.ok) {
    // The server's structured code and message are carried through verbatim, so
    // the UI can show WHY a placement was refused without restating the rule.
    const parsed = ApiErrorBody.safeParse(payload);
    throw new ApiError(
      parsed.success ? parsed.data.error.code : "unknown",
      parsed.success ? parsed.data.error.message : "The local account API returned an error.",
      response.status,
    );
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiError(
      "malformed",
      "The local account API returned an unexpected shape.",
      response.status,
    );
  }
  return parsed.data;
}
