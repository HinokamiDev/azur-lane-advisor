export type AssetErrorCode =
  | "catalog-not-found"
  | "malformed-catalog"
  | "unsupported-schema-version"
  | "catalog-write-failed"
  | "missing-inputs"
  | "ship-not-found"
  | "ambiguous-ship"
  | "skill-not-found";

export class AssetError extends Error {
  readonly code: AssetErrorCode;

  constructor(code: AssetErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AssetError";
    this.code = code;
  }
}
