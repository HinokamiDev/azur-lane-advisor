import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { validate } from "../src/normalization/validate.ts";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");

const result = validate(projectRoot);

for (const w of result.warnings) process.stdout.write(`warning: ${w}\n`);
for (const e of result.errors) process.stderr.write(`error: ${e}\n`);

if (result.ok) {
  process.stdout.write(
    `\nValidation passed. ${result.warnings.length} warnings, 0 errors.\n`,
  );
  process.exit(0);
} else {
  process.stderr.write(
    `\nValidation failed. ${result.errors.length} errors, ${result.warnings.length} warnings.\n`,
  );
  process.exit(1);
}
