import type { ApiProgressRequest, ApiShipDetail } from "../../../src/web-api/schemas.ts";

/**
 * Pure form logic for the progression editor.
 *
 * Client-side checks exist only to catch mistakes before a round trip. The
 * server/domain remains authoritative — src/account/service.ts re-validates
 * everything, and the UI shows whatever it rejects.
 */

/** Text values, because form inputs are text. "" means "no value recorded". */
export interface FormValues {
  level: string;
  /** skillId -> level text */
  skills: Record<string, string>;
  /** "YYYY-MM-DD" or "" (= now). */
  observedAt: string;
}

export type FormErrors = Record<string, string>;

/** Preload the form with whatever is already saved. */
export function initialFormValues(detail: ApiShipDetail, today: string): FormValues {
  return {
    level: detail.dock?.level == null ? "" : String(detail.dock.level),
    skills: Object.fromEntries(
      detail.skills.map((s) => [s.id, s.savedLevel == null ? "" : String(s.savedLevel)]),
    ),
    observedAt: today,
  };
}

function parseLevelField(raw: string): { value: number | null; error: string | null } {
  const text = raw.trim();
  if (text === "") return { value: null, error: null };
  if (!/^\d+$/.test(text)) return { value: null, error: "Must be a whole number." };
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1) return { value: null, error: "Must be 1 or higher." };
  return { value: n, error: null };
}

export function validateForm(detail: ApiShipDetail, values: FormValues): FormErrors {
  const errors: FormErrors = {};

  const level = parseLevelField(values.level);
  if (level.error !== null) errors["level"] = level.error;

  for (const skill of detail.skills) {
    const raw = values.skills[skill.id] ?? "";
    const parsed = parseLevelField(raw);
    if (parsed.error !== null) {
      errors[skill.id] = parsed.error;
      continue;
    }
    // The real maximum from master data.
    if (parsed.value !== null && skill.maxLevel >= 1 && parsed.value > skill.maxLevel) {
      errors[skill.id] = `Must be between 1 and ${skill.maxLevel}.`;
    }
  }

  return errors;
}

/**
 * Build the request body. Only skills that BELONG to this ship are ever sent —
 * the skill list comes from master data, not from user input.
 */
export function toProgressRequest(detail: ApiShipDetail, values: FormValues): ApiProgressRequest {
  const skills: ApiProgressRequest["skills"] = [];
  for (const skill of detail.skills) {
    const parsed = parseLevelField(values.skills[skill.id] ?? "");
    if (parsed.value !== null) skills.push({ skillId: skill.id, level: parsed.value });
  }
  return {
    level: parseLevelField(values.level).value,
    skills,
    observedAt: values.observedAt.trim(),
  };
}

/**
 * True when the form would change nothing. The server would refuse to fabricate
 * an update anyway; this lets the UI say so up front and point at Confirm.
 */
export function isUnchanged(detail: ApiShipDetail, values: FormValues): boolean {
  if (detail.dock === null) return false;

  const next = toProgressRequest(detail, values);
  if (next.level !== detail.dock.level) return false;

  const saved = new Map(detail.dock.skills.map((s) => [s.skillId, s.level]));
  if (saved.size !== next.skills.length) return false;
  return next.skills.every((s) => saved.get(s.skillId) === s.level);
}

/** Local YYYY-MM-DD, for the date input's default. */
export function todayIsoDate(now: Date): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
