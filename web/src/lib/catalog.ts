import {
  WEB_CATALOG_SCHEMA_VERSION,
  WEB_CATALOG_URL,
  WebCatalog,
  WebCatalogEnvelope,
  type WebCatalog as WebCatalogType,
} from "../../../src/web-catalog/schemas.ts";

export type CatalogErrorKind = "not-prepared" | "unsupported-version" | "malformed" | "network";

export class CatalogError extends Error {
  readonly kind: CatalogErrorKind;
  /** What the user should actually do about it. */
  readonly hint: string;

  constructor(kind: CatalogErrorKind, message: string, hint: string) {
    super(message);
    this.name = "CatalogError";
    this.kind = kind;
    this.hint = hint;
  }
}

const PREPARE_HINT = "Run `npm run web:prepare` to generate it, then reload.";

/** Parse an already-fetched payload. Split out so it is testable without a network. */
export function parseCatalog(payload: unknown): WebCatalogType {
  const envelope = WebCatalogEnvelope.safeParse(payload);
  if (!envelope.success) {
    throw new CatalogError(
      "malformed",
      "The ship catalog file is not a valid catalog.",
      PREPARE_HINT,
    );
  }
  if (envelope.data.schemaVersion !== WEB_CATALOG_SCHEMA_VERSION) {
    throw new CatalogError(
      "unsupported-version",
      `This build reads catalog schema v${WEB_CATALOG_SCHEMA_VERSION}, but the file is v${envelope.data.schemaVersion}.`,
      "Regenerate it with `npm run web:prepare`.",
    );
  }

  const parsed = WebCatalog.safeParse(payload);
  if (!parsed.success) {
    throw new CatalogError(
      "malformed",
      "The ship catalog file failed validation.",
      "Regenerate it with `npm run web:prepare`.",
    );
  }
  return parsed.data;
}

/** Fetches the single generated file. The browser never reads data/ or external/. */
export async function fetchCatalog(url: string = WEB_CATALOG_URL): Promise<WebCatalogType> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    throw new CatalogError("network", "Could not load the ship catalog.", PREPARE_HINT);
  }

  if (response.status === 404) {
    throw new CatalogError("not-prepared", "The ship catalog has not been generated yet.", PREPARE_HINT);
  }
  if (!response.ok) {
    throw new CatalogError(
      "network",
      `Could not load the ship catalog (HTTP ${response.status}).`,
      PREPARE_HINT,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new CatalogError(
      "malformed",
      "The ship catalog file is not valid JSON.",
      "Regenerate it with `npm run web:prepare`.",
    );
  }
  return parseCatalog(payload);
}
