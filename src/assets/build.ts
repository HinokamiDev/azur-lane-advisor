import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { Equipment, Ship, Skill } from "../normalization/schemas.ts";
import { MASTER_DIR_REL } from "../normalization/sync.ts";
import { UpstreamSourcesManifest } from "../data-sources/manifest.ts";
import { AssetError } from "./errors.ts";
import { loadFernandoImageSource, type FernandoImageSource } from "./providers/fernando.ts";
import { loadLycorisImageSource, type LycorisImageSource } from "./providers/lycoris.ts";
import { PROVIDERS, providerPriority } from "./providers/registry.ts";
import {
  ASSET_CATALOG_SCHEMA_VERSION,
  AssetCatalogManifest,
  EquipmentAssets,
  ShipAssets,
  SkillAssets,
  type AssetCandidate,
  type AssetCatalog,
} from "./schemas.ts";

export interface BuildInputs {
  readonly ships: readonly Ship[];
  readonly skills: readonly Skill[];
  readonly equipment: readonly Equipment[];
  readonly lycoris: LycorisImageSource;
  readonly fernando: FernandoImageSource | null;
  readonly fernandoCommit: string | null;
  readonly lycorisPackageVersion: string;
}

/**
 * Read master data + the upstream sources the providers need.
 *
 * Fernando is optional upstream (see src/data-sources/config.ts), so a missing
 * Fernando clone degrades coverage rather than failing the build. Master data
 * and Lycoris are required.
 */
export function loadBuildInputs(projectRoot: string): BuildInputs {
  const masterDir = resolve(projectRoot, MASTER_DIR_REL);
  const shipsPath = resolve(masterDir, "ships.json");
  const skillsPath = resolve(masterDir, "skills.json");
  const equipmentPath = resolve(masterDir, "equipment.json");
  const missing = [shipsPath, skillsPath, equipmentPath].filter((p) => !existsSync(p));
  if (missing.length > 0) {
    throw new AssetError(
      "missing-inputs",
      `generated master data not found:\n${missing.map((m) => `  ${m}`).join("\n")}\n` +
        `Run \`npm run data:sync\` first.`,
    );
  }

  const ships = z.array(Ship).parse(JSON.parse(readFileSync(shipsPath, "utf8")));
  const skills = z.array(Skill).parse(JSON.parse(readFileSync(skillsPath, "utf8")));
  const equipment = z.array(Equipment).parse(JSON.parse(readFileSync(equipmentPath, "utf8")));

  const manifestPath = resolve(projectRoot, "data/manifests/upstream-sources.json");
  if (!existsSync(manifestPath)) {
    throw new AssetError(
      "missing-inputs",
      `upstream manifest not found at ${manifestPath}. Run \`npm run data:bootstrap\` first.`,
    );
  }
  const upstream = UpstreamSourcesManifest.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
  const bySource = new Map(upstream.sources.map((s) => [s.name, s]));

  const lycorisEntry = bySource.get("lycoris-package");
  if (!lycorisEntry?.packageVersion) {
    throw new AssetError("missing-inputs", `lycoris-package missing from the upstream manifest.`);
  }

  const fernandoEntry = bySource.get("fernando-azur-lane");
  let fernando: FernandoImageSource | null = null;
  let fernandoCommit: string | null = null;
  if (fernandoEntry?.localPath && existsSync(resolve(projectRoot, fernandoEntry.localPath))) {
    fernando = loadFernandoImageSource(resolve(projectRoot, fernandoEntry.localPath));
    fernandoCommit = fernandoEntry.resolvedCommit ?? null;
  }

  return {
    ships,
    skills,
    equipment,
    lycoris: loadLycorisImageSource(projectRoot),
    fernando,
    fernandoCommit,
    lycorisPackageVersion: lycorisEntry.packageVersion,
  };
}

const byPriority = (a: AssetCandidate, b: AssetCandidate): number =>
  providerPriority(a.provider) - providerPriority(b.provider) || a.url.localeCompare(b.url);

/**
 * Build the catalog. Pure over its inputs: same inputs -> same bytes.
 *
 * An entity with no candidate is simply omitted — missing art is a normal
 * result, not an error, and never damages the catalog.
 */
export function buildCatalog(inputs: BuildInputs): AssetCatalog {
  const ships: ShipAssets[] = [];
  let candidates = 0;

  for (const ship of inputs.ships) {
    const thumbnails: AssetCandidate[] = [];
    const paintings: AssetCandidate[] = [];

    const lyThumb = inputs.lycoris.thumbnail(ship.id);
    if (lyThumb) thumbnails.push(lyThumb);

    const lyPaint = inputs.lycoris.painting(ship.id);
    if (lyPaint) paintings.push(lyPaint);

    const fePaint = inputs.fernando?.painting(ship.id) ?? null;
    if (fePaint) paintings.push(fePaint);

    if (thumbnails.length === 0 && paintings.length === 0) continue;

    thumbnails.sort(byPriority);
    paintings.sort(byPriority);
    candidates += thumbnails.length + paintings.length;
    ships.push({ shipId: ship.id, thumbnails, paintings });
  }

  const skills: SkillAssets[] = [];
  for (const skill of inputs.skills) {
    const icons: AssetCandidate[] = [];
    const feIcon = inputs.fernando?.skillIcon(skill.id) ?? null;
    if (feIcon) icons.push(feIcon);

    if (icons.length === 0) continue;
    icons.sort(byPriority);
    candidates += icons.length;
    skills.push({ skillId: skill.id, icons });
  }

  // Equipment icons: Fernando only, keyed by the CANONICAL equipment id.
  const equipment: EquipmentAssets[] = [];
  for (const item of inputs.equipment) {
    const icons: AssetCandidate[] = [];
    const feIcon = inputs.fernando?.equipmentIcon(item.id) ?? null;
    if (feIcon) icons.push(feIcon);

    if (icons.length === 0) continue;
    icons.sort(byPriority);
    candidates += icons.length;
    equipment.push({ equipmentId: item.id, icons });
  }

  // Deterministic ordering, independent of master-file order.
  ships.sort((a, b) => a.shipId.localeCompare(b.shipId));
  skills.sort((a, b) => a.skillId.localeCompare(b.skillId));
  equipment.sort((a, b) => a.equipmentId.localeCompare(b.equipmentId));

  const shipsWithThumbnail = ships.filter((s) => s.thumbnails.length > 0).length;
  const shipsWithPainting = ships.filter((s) => s.paintings.length > 0).length;

  const manifest: AssetCatalogManifest = {
    schemaVersion: ASSET_CATALOG_SCHEMA_VERSION,
    sourcePins: {
      fernandoCommit: inputs.fernandoCommit,
      lycorisPackageVersion: inputs.lycorisPackageVersion,
    },
    providers: [...PROVIDERS].sort((a, b) => a.priority - b.priority),
    counts: {
      masterShips: inputs.ships.length,
      masterSkills: inputs.skills.length,
      shipsWithAnyAsset: ships.length,
      shipsWithThumbnail,
      shipsWithPainting,
      skillsWithIcon: skills.length,
      masterEquipment: inputs.equipment.length,
      equipmentWithIcon: equipment.length,
      shipsWithNoAsset: inputs.ships.length - ships.length,
      skillsWithNoIcon: inputs.skills.length - skills.length,
      equipmentWithNoIcon: inputs.equipment.length - equipment.length,
      candidates,
    },
    // Filled in by the writer, which is what hashes the serialized bytes.
    files: {},
  };

  return { manifest, ships, skills, equipment };
}
