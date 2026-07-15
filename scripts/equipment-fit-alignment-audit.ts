import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  AlignmentAuditError,
  formatAlignmentAudit,
  runAlignmentAudit,
} from "../src/equipment-fit/alignment-audit.ts";

/**
 * Run the Equipment Fit Engine over the fixed alignment scenarios and print the
 * deterministic result. `--json` emits the raw audit object instead of the
 * human table.
 *
 * Reads local master data only — no network, no account data (`.local/`), and it
 * writes nothing (it does not touch generated master data).
 */
const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");

try {
  const audit = runAlignmentAudit(projectRoot);
  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(audit, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatAlignmentAudit(audit)}\n`);
  }
} catch (err) {
  if (err instanceof AlignmentAuditError) {
    process.stderr.write(`alignment audit failed: ${err.message}\n`);
    process.exit(1);
  }
  throw err;
}
