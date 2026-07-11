import { resolve } from "node:path";
import { lookup } from "../normalization/lookup.ts";
import type { Equipment, Ship, Skill } from "../normalization/schemas.ts";
import { AssetError } from "./errors.ts";
import { loadCatalog } from "./loader.ts";
import { AssetResolver } from "./resolver.ts";
import { ASSETS_DIR_REL, type AssetCandidate } from "./schemas.ts";

const USAGE = `Resolve remote image REFERENCES for ships and skills.

Usage:
  npm run assets:sync                        regenerate the asset catalog
  npm run assets:lookup -- ship "Belfast"    thumbnail + painting candidates
  npm run assets:lookup -- ship 20212        by canonical id
  npm run assets:lookup -- skill 10610       skill icon candidates
  npm run assets:lookup -- equipment 34100  equipment icon candidates

No image is ever downloaded. These commands resolve URLs only.
Game artwork is NOT covered by this project's GPL license.
`;

export interface CliIo {
  readonly out: (s: string) => void;
  readonly err: (s: string) => void;
}

const defaultIo: CliIo = {
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
};

export function runAssetsLookupCli(
  argv: readonly string[],
  projectRoot: string,
  io: CliIo = defaultIo,
): number {
  const [entity, ...rest] = argv;
  const query = rest.join(" ").trim();

  if (entity === undefined || entity === "help" || entity === "--help") {
    io.out(USAGE);
    return entity === undefined ? 2 : 0;
  }
  if (entity !== "ship" && entity !== "skill" && entity !== "equipment") {
    io.err(`unknown entity: ${entity}\n\n${USAGE}`);
    return 2;
  }
  if (query === "") {
    io.err(`\`${entity}\` needs a name or canonical id.\n\n${USAGE}`);
    return 2;
  }

  let resolver: AssetResolver;
  try {
    resolver = new AssetResolver(loadCatalog(resolve(projectRoot, ASSETS_DIR_REL)));
  } catch (err) {
    if (err instanceof AssetError && err.code === "catalog-not-found") {
      io.err(
        `No asset catalog has been generated yet.\n` +
          `Run this first:\n\n  npm run assets:sync\n`,
      );
      return 1;
    }
    io.err(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  try {
    if (entity === "ship") return shipLookup(resolver, projectRoot, query, io);
    if (entity === "equipment") return equipmentLookup(resolver, projectRoot, query, io);
    return skillLookup(resolver, projectRoot, query, io);
  } catch (err) {
    if (err instanceof AssetError) {
      io.err(`${err.message}\n`);
      return 1;
    }
    io.err(`asset lookup failed: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

/** Reuses the existing canonical master lookup — no new matching logic here. */
function resolveOne<T extends Ship | Skill | Equipment>(
  projectRoot: string,
  entity: "ship" | "skill" | "equipment",
  query: string,
  label: (r: T) => string,
): T {
  const result = lookup(projectRoot, entity, query);
  if (result.matches.length === 0) {
    throw new AssetError(
      entity === "ship" ? "ship-not-found" : "skill-not-found",
      `no master ${entity} matches "${query}".`,
    );
  }
  if (result.matches.length > 1) {
    const candidates = result.matches
      .map((m) => `  ${m.record.id}  ${label(m.record as T)}`)
      .join("\n");
    throw new AssetError(
      "ambiguous-ship",
      `"${query}" matches ${result.matches.length} ${entity}s. Re-run with a canonical id:\n${candidates}`,
    );
  }
  return result.matches[0]!.record as T;
}

function shipName(s: Ship): string {
  return s.names.en ?? s.names.global ?? s.names.code ?? s.id;
}

function shipLookup(
  resolver: AssetResolver,
  projectRoot: string,
  query: string,
  io: CliIo,
): number {
  const ship = resolveOne<Ship>(
    projectRoot,
    "ship",
    query,
    (s) => `${shipName(s)} (${s.rarity.code}, ${s.hullType.code})`,
  );

  io.out(`${shipName(ship)}  [${ship.id}]\n\n`);
  printCandidates("Thumbnails", resolver.shipThumbnails(ship.id), resolver, io);
  printCandidates("Paintings", resolver.shipPaintings(ship.id), resolver, io);
  printLicenseFooter(
    [...resolver.shipThumbnails(ship.id), ...resolver.shipPaintings(ship.id)],
    resolver,
    io,
  );
  return 0;
}

function skillLookup(
  resolver: AssetResolver,
  projectRoot: string,
  query: string,
  io: CliIo,
): number {
  const skill = resolveOne<Skill>(projectRoot, "skill", query, (s) => s.name);

  io.out(`${skill.name}  [${skill.id}]\n\n`);
  const icons = resolver.skillIcons(skill.id);
  printCandidates("Icons", icons, resolver, io);
  printLicenseFooter(icons, resolver, io);
  return 0;
}

function equipmentLookup(
  resolver: AssetResolver,
  projectRoot: string,
  query: string,
  io: CliIo,
): number {
  const item = resolveOne<Equipment>(
    projectRoot,
    "equipment",
    query,
    (e) => `${e.names.en ?? e.id} (${e.rarity.code}, ${e.type.code})`,
  );

  io.out(`${item.names.en ?? item.id}  [${item.id}]\n\n`);
  const icons = resolver.equipmentIcons(item.id);
  printCandidates("Icons", icons, resolver, io);
  printLicenseFooter(icons, resolver, io);
  return 0;
}

function printCandidates(
  title: string,
  candidates: readonly AssetCandidate[],
  resolver: AssetResolver,
  io: CliIo,
): void {
  io.out(`${title} (${candidates.length}):\n`);
  if (candidates.length === 0) {
    // Missing art is a normal catalog result, not corrupted data.
    io.out(`  (no candidate — no provider covers this asset)\n\n`);
    return;
  }
  for (const [i, c] of candidates.entries()) {
    const p = resolver.provider(c.provider);
    const warn = resolver.licenseUnresolved(c.provider) ? "  [license: UNRESOLVED]" : "";
    io.out(`  ${i + 1}. ${p?.name ?? c.provider}${warn}\n`);
    io.out(`     ${c.url}\n`);
    io.out(`     via ${c.sourceRef}\n`);
  }
  io.out(`\n`);
}

function printLicenseFooter(
  candidates: readonly AssetCandidate[],
  resolver: AssetResolver,
  io: CliIo,
): void {
  const unresolved = [...new Set(candidates.map((c) => c.provider))].filter((id) =>
    resolver.licenseUnresolved(id),
  );
  if (unresolved.length === 0) return;

  io.out(`License warning\n`);
  for (const id of unresolved) {
    const p = resolver.provider(id);
    io.out(`  ${p?.name ?? id}: ${p?.licenseNote ?? "license status unresolved."}\n`);
  }
  io.out(
    `  These are references only. Nothing was downloaded. Azur Lane artwork belongs to\n` +
      `  Manjuu, Xiamen Yongshi and Yostar Inc., is NOT covered by this project's GPL\n` +
      `  license, and resolving a URL grants no right to redistribute the image.\n`,
  );
}
