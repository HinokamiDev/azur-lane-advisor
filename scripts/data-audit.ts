import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { audit } from "../src/data-sources/audit.ts";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");

await audit({ projectRoot });

process.stdout.write("\nAudit complete.\n");
