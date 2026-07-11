import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { runAssetsLookupCli } from "../src/assets/cli.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

process.exitCode = runAssetsLookupCli(process.argv.slice(2), projectRoot);
