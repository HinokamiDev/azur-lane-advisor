import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { sync } from "../src/normalization/sync.ts";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");

try {
  await sync({ projectRoot });
  process.stdout.write("\nSync complete.\n");
  process.exit(0);
} catch (err) {
  process.stderr.write(
    `\nSync failed: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
}
