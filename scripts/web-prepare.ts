import { fileURLToPath } from "node:url";
import { dirname, relative, resolve } from "node:path";
import { prepareWebCatalog, WebPrepareError } from "../src/web-catalog/prepare.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

try {
  const r = await prepareWebCatalog(projectRoot);
  if (r.assetCatalogGenerated) {
    process.stdout.write(`Asset catalog was missing — generated it via assets:sync.\n`);
  }
  process.stdout.write(
    `Browser ship catalog written to ${relative(projectRoot, r.path)} (gitignored)\n` +
      `  Ships: ${r.shipCount}\n` +
      `  With a thumbnail reference: ${r.withThumbnail}\n` +
      `  With a painting reference:  ${r.withPainting}\n` +
      `  With no image at all:       ${r.withoutImage} (these render a placeholder)\n` +
      `Browser equipment catalog written to ${relative(projectRoot, r.equipmentPath)} (gitignored)\n` +
      `  Equipment: ${r.equipmentCount}\n` +
      `  With an icon reference:     ${r.equipmentWithIcon}\n` +
      `  References only — no image was downloaded.\n`,
  );
  process.exitCode = 0;
} catch (err) {
  const msg = err instanceof WebPrepareError || err instanceof Error ? err.message : String(err);
  process.stderr.write(`web:prepare failed.\n\n${msg}\n`);
  process.exitCode = 1;
}
