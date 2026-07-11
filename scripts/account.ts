import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { runAccountCli } from "../src/account/cli.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

process.exitCode = await runAccountCli(process.argv.slice(2), projectRoot);
