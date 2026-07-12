import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { auditSkills, formatAudit, SkillAuditError } from "../src/skill-audit/audit.ts";

/**
 * Factual audit of the skill data actually present in this repository.
 *
 * Reads local files only — no network. Writes nothing: it does not touch
 * generated master data, and it produces no effect model, roles or scores.
 */
const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");

try {
  process.stdout.write(`${formatAudit(auditSkills(projectRoot))}\n`);
} catch (err) {
  if (err instanceof SkillAuditError) {
    process.stderr.write(`skill audit failed: ${err.message}\n`);
    process.exit(1);
  }
  throw err;
}
