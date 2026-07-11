import { fileURLToPath } from "node:url";
import { dirname, relative, resolve } from "node:path";
import { syncAssets } from "../src/assets/sync.ts";
import { AssetError } from "../src/assets/errors.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

try {
  const { dir, catalog } = await syncAssets(projectRoot);
  const c = catalog.manifest.counts;

  process.stdout.write(
    `Asset catalog written to ${relative(projectRoot, dir)}/ (gitignored)\n` +
      `  Ships:  ${c.shipsWithAnyAsset}/${c.masterShips} with any asset ` +
      `(${c.shipsWithThumbnail} thumbnail, ${c.shipsWithPainting} painting)\n` +
      `  Skills: ${c.skillsWithIcon}/${c.masterSkills} with an icon\n` +
      `  Equipment: ${c.equipmentWithIcon}/${c.masterEquipment} with an icon\n` +
      `  Candidates: ${c.candidates} references (no images downloaded)\n` +
      `  Not covered: ${c.shipsWithNoAsset} ships, ${c.skillsWithNoIcon} skills, ` +
      `${c.equipmentWithNoIcon} equipment\n`,
  );
  process.exitCode = 0;
} catch (err) {
  const msg = err instanceof AssetError || err instanceof Error ? err.message : String(err);
  process.stderr.write(`assets:sync failed: ${msg}\n`);
  process.exitCode = 1;
}
