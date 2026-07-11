import { AccountError } from "./errors.ts";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parse a user-supplied observation date.
 *
 *   ""            -> `now`
 *   "2026-07-11"  -> that day at 00:00:00 UTC (date-only input is deliberately
 *                    interpreted in UTC, not local time, so the stored instant
 *                    does not depend on the machine's timezone)
 *   ISO date/time -> parsed as-is
 *
 * The result is always normalised to an ISO-8601 UTC instant by the caller via
 * `toIsoTimestamp`.
 */
export function parseObservationDate(input: string, now: Date): Date {
  const raw = input.trim();
  if (raw === "") return now;

  if (DATE_ONLY.test(raw)) {
    const d = new Date(`${raw}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime())) {
      throw new AccountError("invalid-date", `not a valid date: ${raw}`);
    }
    return d;
  }

  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    throw new AccountError(
      "invalid-date",
      `not a valid date/time: ${raw} (use an ISO value like 2026-07-11 or 2026-07-11T18:30:00Z, or leave empty for now)`,
    );
  }
  return d;
}

export function toIsoTimestamp(d: Date): string {
  if (Number.isNaN(d.getTime())) {
    throw new AccountError("invalid-date", "invalid Date instance");
  }
  return d.toISOString();
}

/** Short, human-readable rendering for terminal output. */
export function formatTimestamp(iso: string | null): string {
  if (iso === null) return "never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().replace("T", " ").slice(0, 16) + "Z";
}
