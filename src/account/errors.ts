export type AccountErrorCode =
  | "account-not-found"
  | "malformed-account-file"
  | "unsupported-schema-version"
  | "write-failed"
  | "ship-not-found"
  | "ambiguous-ship"
  | "ship-already-in-dock"
  | "ship-not-in-dock"
  | "skill-not-on-ship"
  | "invalid-level"
  | "invalid-date"
  | "review-already-active"
  | "no-active-review"
  | "equipment-not-found"
  | "equipment-copy-not-found"
  | "invalid-enhancement"
  | "invalid-copy-count"
  | "assignment-not-found"
  | "incompatible-assignment"
  | "copy-is-equipped"
  // ---- saved fleets ----
  | "fleet-not-found"
  | "invalid-fleet-name"
  | "ship-already-in-fleet"
  | "position-occupied"
  // Reused verbatim from the formation domain (src/fleet/formation.ts) so a
  // rejection keeps the SAME code end to end, from the rule to the HTTP body.
  | "position-not-found"
  | "main-fleet-required"
  | "vanguard-required"
  | "submarine-not-supported"
  | "formation-side-unsupported"
  | "formation-side-unknown";

export class AccountError extends Error {
  readonly code: AccountErrorCode;

  constructor(code: AccountErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AccountError";
    this.code = code;
  }
}
