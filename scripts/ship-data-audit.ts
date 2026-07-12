import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { auditShips, formatShipAudit, ShipAuditError } from "../src/ship-audit/audit.ts";

/**
 * Factual inventory of what this repository knows about a ship.
 *
 * Reads local files only — no network. Writes nothing: it does not touch
 * generated master data, it does not modify normalization, and it never reads
 * personal account data under `.local/`.
 */
const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");

try {
  process.stdout.write(`${formatShipAudit(auditShips(projectRoot))}\n`);
} catch (err) {
  if (err instanceof ShipAuditError) {
    process.stderr.write(`ship audit failed: ${err.message}\n`);
    process.exit(1);
  }
  throw err;
}
