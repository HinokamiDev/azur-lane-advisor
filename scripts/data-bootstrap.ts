import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { bootstrap } from "../src/data-sources/bootstrap.ts";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");

const result = await bootstrap({ projectRoot });

if (result.failures.length > 0) {
  process.stderr.write(
    `\n${result.failures.length} required source(s) failed:\n` +
      result.failures.map((f) => `  - ${f}`).join("\n") +
      "\n",
  );
  process.exit(1);
}

const required = result.manifest.sources.filter((s) => s.required);
const usable = required.every((s) =>
  s.status === "installed" || s.status === "updated" || s.status === "unchanged",
);
if (!usable) {
  process.stderr.write("\nAt least one required source is not usable.\n");
  process.exit(1);
}

process.stdout.write("\nBootstrap complete.\n");
process.exit(0);
