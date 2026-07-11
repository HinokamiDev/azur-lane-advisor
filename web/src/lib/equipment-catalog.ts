import {
  WEB_EQUIPMENT_SCHEMA_VERSION,
  WEB_EQUIPMENT_URL,
  WebCatalogEnvelope,
  WebEquipmentCatalog,
  type WebEquipmentCatalog as WebEquipmentCatalogType,
} from "../../../src/web-catalog/schemas.ts";
import { CatalogError } from "./catalog.ts";

const PREPARE_HINT = "Run `npm run web:prepare` to generate it, then reload.";

/** Parse an already-fetched payload. Split out so it is testable without a network. */
export function parseEquipmentCatalog(payload: unknown): WebEquipmentCatalogType {
  const envelope = WebCatalogEnvelope.safeParse(payload);
  if (!envelope.success) {
    throw new CatalogError("malformed", "The equipment catalog file is not valid.", PREPARE_HINT);
  }
  if (envelope.data.schemaVersion !== WEB_EQUIPMENT_SCHEMA_VERSION) {
    throw new CatalogError(
      "unsupported-version",
      `This build reads equipment catalog v${WEB_EQUIPMENT_SCHEMA_VERSION}, but the file is v${envelope.data.schemaVersion}.`,
      "Regenerate it with `npm run web:prepare`.",
    );
  }

  const parsed = WebEquipmentCatalog.safeParse(payload);
  if (!parsed.success) {
    throw new CatalogError(
      "malformed",
      "The equipment catalog file failed validation.",
      "Regenerate it with `npm run web:prepare`.",
    );
  }
  return parsed.data;
}

export async function fetchEquipmentCatalog(
  url: string = WEB_EQUIPMENT_URL,
): Promise<WebEquipmentCatalogType> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    throw new CatalogError("network", "Could not load the equipment catalog.", PREPARE_HINT);
  }

  if (response.status === 404) {
    throw new CatalogError(
      "not-prepared",
      "The equipment catalog has not been generated yet.",
      PREPARE_HINT,
    );
  }
  if (!response.ok) {
    throw new CatalogError(
      "network",
      `Could not load the equipment catalog (HTTP ${response.status}).`,
      PREPARE_HINT,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new CatalogError(
      "malformed",
      "The equipment catalog file is not valid JSON.",
      "Regenerate it with `npm run web:prepare`.",
    );
  }
  return parseEquipmentCatalog(payload);
}
