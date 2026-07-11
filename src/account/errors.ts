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
  | "no-active-review";

export class AccountError extends Error {
  readonly code: AccountErrorCode;

  constructor(code: AccountErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AccountError";
    this.code = code;
  }
}
