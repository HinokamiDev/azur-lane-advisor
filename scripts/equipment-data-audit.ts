import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  auditEquipment,
  EquipmentAuditError,
  formatEquipmentAudit,
} from "../src/equipment-audit/audit.ts";

/**
 * Factual inventory of what this repository knows about EQUIPMENT.
 *
 * Reads local files only — no network. Writes nothing: it does not touch
 * generated master data, it does not modify normalization, and it never reads
 * personal account data under `.local/`.
 */
const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");

try {
  process.stdout.write(`${formatEquipmentAudit(auditEquipment(projectRoot))}\n`);
} catch (err) {
  if (err instanceof EquipmentAuditError) {
    process.stderr.write(`equipment audit failed: ${err.message}\n`);
    process.exit(1);
  }
  throw err;
}
