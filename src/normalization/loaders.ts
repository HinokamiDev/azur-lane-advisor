import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { UpstreamSourcesManifest } from "../data-sources/manifest.ts";

// Runtime-narrowed types for the actual on-disk shapes we depend on.
// We deliberately keep these permissive — only fields actually consumed by
// the normalizer are typed. Anything unknown stays `unknown` so we cannot
// accidentally invent fields.

export interface MrLarSlot {
  parallel: number;
  efficiency: number;
  base: number;
  preload: number;
  types: number[];
  default_id: number;
  capacity?: number;
}

export interface MrLarShip {
  global_name: string;
  id: number;
  gid: number;
  flags: number;
  name: string;
  rarity: number;
  tags: unknown;
  nation: number;
  hull: number;
  skills: unknown;
  slots: unknown;
  stats: unknown;
  /** Per-limit-break-stage metadata: stars, level gate, level cap, oil cost. */
  lb_data?: unknown;
  date: number;
  fleet_tech?: unknown;
  retro?: unknown;
  research?: unknown;
  skins?: number[];
  servers?: string[];
  icon?: string;
  aliases?: string[];
  class?: string;
  sub_class?: string;
  unique_aug?: number;
  oath_skin?: boolean;
}

export interface MrLarEquipment {
  icon: string;
  id: number;
  name: string;
  rarity: number;
  skills: number[];
  nation: number;
  max: number;
  stats: Array<{ stat: string; values: number[] }>;
  servers?: string[];
  type: number;
  limit_group: number;
  labels: unknown;
  speciality: string;
  obtainable: boolean;
  important: boolean;
  aliases?: string[];
  tech: number;
  hull_restriction: number[];
  armaments?: unknown;
  weapon?: unknown;
  equippable_main?: number[];
  equippable_sub?: number[];
}

export interface MrLarAugment {
  icon: string;
  id: number;
  name: string;
  rarity: number;
  skills: number[];
  nation: number;
  max: number;
  stats: Array<{ stat: string; values: number[] }>;
  type: number;
  limit_group: number;
  labels: unknown;
  speciality: string;
  obtainable: boolean;
  important: boolean;
  aliases?: string[];
  skill_upgrades: Array<{ replace: number | null; with: number }>;
  craftable: boolean;
}

export interface MrLarSkill {
  description: string;
  opsi_description: string | null;
  name: string;
  max: number;
  id: number;
  type: number;
  icon: number | string | null;
  values: string[][];
  opsi_values?: string[][];
}

export interface MrLarShipAlias {
  name: string;
  aliases: string[];
}

export interface FernandoShip {
  id: number;
  gid: number;
  cid?: number;
  sid: number[];
  name: string;
  codename?: string;
  class?: string;
  nationality: number;
  type: number;
  rarity: number;
  obtain?: string[];
  breakout?: unknown;
  equipment?: unknown;
}

export interface FernandoEquipment {
  name: string;
  desc?: string;
  label?: unknown;
  rarity: number;
  nationality: number;
  type: number;
  icon?: string;
}

export interface FernandoSkill {
  id: number;
  type: number;
  name: string;
  desc?: string;
  icon?: string;
  max_level?: number;
}

export interface RawEnShipTemplate {
  id: number;
  type: number;
  star: number;
  star_max: number;
  max_level: number;
  strengthen_id: number;
  group_type: number;
  specific_type: number;
}

export interface RawEnShipStatistics {
  id: number;
  name: string;
  english_name: string;
  type: number;
  nationality: number;
  rarity: number;
  scale?: number;
  attrs?: number[];
  attrs_growth?: number[];
  default_equip_list?: number[];
}

/**
 * One entry of `EN/ShareCfg/ship_data_by_type.json`, keyed by HULL TYPE id.
 *
 * `team_type` is the game's own fleet-side label. Every field is optional here
 * because the file also carries a non-numeric `"all"` aggregate key that has
 * none of them — callers must tolerate its absence rather than assume a side.
 */
export interface RawEnShipDataByType {
  ship_type?: number;
  type_name?: string;
  team_type?: string | number;
  team_limit?: number;
}

export interface RawEnEquipTemplate {
  id: number;
  type: number;
  level: number;
  next?: number;
  prev?: number;
  equip_limit?: number;
  group?: number;
}

export interface RawEnEquipStatistics {
  id: number;
  name: string;
  rarity: number;
  nationality: number;
  tech: number;
  skill_id?: number[];
  hidden_skill_id?: number[];
  speciality?: string;
  label?: unknown;
  equip_parameters?: unknown;
}

export interface RawEnSkill {
  id: number;
  name: string;
  desc: string;
  desc_get?: string;
  desc_add?: unknown;
  desc_get_add?: unknown;
  max_level: number;
  type: number;
}

export interface LycorisShipListEntry {
  id: string;
  name: string;
  hullType: string;
  rarity: string;
}

export interface LycorisShip {
  id: string;
  names: { en?: string; jp?: string; cn?: string; code?: string };
  rarity: string;
  hullType: string;
  class?: string;
  thumbnail?: string;
  wikiUrl?: string;
}

export interface LoadedSources {
  readonly manifest: UpstreamSourcesManifest;
  readonly mrlar: {
    readonly ships: Record<string, MrLarShip>;
    readonly equipments: Record<string, MrLarEquipment>;
    readonly skills: Record<string, MrLarSkill>;
    readonly augments: Record<string, MrLarAugment>;
    readonly shipAliases: Record<string, MrLarShipAlias>;
    readonly equipAliases: Record<string, { name: string; aliases: string[] }>;
    readonly shipRetroCost: Record<string, unknown>;
    readonly techGroups: Record<string, unknown>;
    readonly commit: string;
  };
  readonly rawEn: {
    readonly shipTemplate: Record<string, RawEnShipTemplate>;
    readonly shipStatistics: Record<string, RawEnShipStatistics>;
    readonly shipBreakout: Record<string, unknown>;
    readonly shipDataGroup: Record<string, unknown>;
    readonly shipDataTrans: Record<string, unknown>;
    readonly shipDataByType: Record<string, RawEnShipDataByType>;
    readonly equipTemplate: Record<string, RawEnEquipTemplate>;
    readonly equipStatistics: Record<string, RawEnEquipStatistics>;
    readonly skill: Record<string, RawEnSkill>;
    readonly commit: string;
  };
  readonly fernando: {
    readonly ships: FernandoShip[];
    readonly equipment: Record<string, FernandoEquipment>;
    readonly skill: Record<string, FernandoSkill>;
    readonly commit: string;
  } | null;
  readonly lycoris: {
    readonly shipList: LycorisShipListEntry[];
    readonly ships: Record<string, LycorisShip>;
    readonly packageVersion: string;
  };
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function loadSources(projectRoot: string): LoadedSources {
  const manifestPath = resolve(projectRoot, "data/manifests/upstream-sources.json");
  if (!existsSync(manifestPath)) {
    throw new Error(
      `Upstream sources manifest not found at ${manifestPath}. Run \`npm run data:bootstrap\` first.`,
    );
  }
  const manifest = UpstreamSourcesManifest.parse(readJson(manifestPath));

  const byName = new Map(manifest.sources.map((s) => [s.name, s]));
  const mrlarEntry = byName.get("mrlar-azur-lane-data");
  const rawEnEntry = byName.get("azur-lane-tools-data");
  const fernandoEntry = byName.get("fernando-azur-lane");
  const lycorisEntry = byName.get("lycoris-package");

  if (!mrlarEntry || !rawEnEntry || !lycorisEntry) {
    throw new Error("Required sources missing from upstream manifest.");
  }
  const requiredStatuses = new Set(["installed", "updated", "unchanged"]);
  for (const e of [mrlarEntry, rawEnEntry, lycorisEntry]) {
    if (!requiredStatuses.has(e.status)) {
      throw new Error(
        `Required source ${e.name} not usable (status=${e.status}). Rerun bootstrap.`,
      );
    }
  }

  const mrlarPath = resolve(projectRoot, mrlarEntry.localPath as string);
  const rawEnPath = resolve(projectRoot, rawEnEntry.localPath as string);
  const lycorisDir = resolve(projectRoot, "node_modules", "@lycoristech", "azurapi");

  const mrlar = {
    ships: readJson<Record<string, MrLarShip>>(join(mrlarPath, "data/ships.json")),
    equipments: readJson<Record<string, MrLarEquipment>>(join(mrlarPath, "data/equipments.json")),
    skills: readJson<Record<string, MrLarSkill>>(join(mrlarPath, "data/skills.json")),
    augments: readJson<Record<string, MrLarAugment>>(join(mrlarPath, "data/augments.json")),
    shipAliases: readJson<Record<string, MrLarShipAlias>>(join(mrlarPath, "meta/ship_aliases.json")),
    equipAliases: readJson<Record<string, { name: string; aliases: string[] }>>(
      join(mrlarPath, "meta/equip_aliases.json"),
    ),
    shipRetroCost: readJson<Record<string, unknown>>(join(mrlarPath, "data/ship_retro_cost.json")),
    techGroups: readJson<Record<string, unknown>>(join(mrlarPath, "data/tech_groups.json")),
    commit: mrlarEntry.resolvedCommit as string,
  };

  const rawEn = {
    shipTemplate: readJson<Record<string, RawEnShipTemplate>>(
      join(rawEnPath, "EN/sharecfgdata/ship_data_template.json"),
    ),
    shipStatistics: readJson<Record<string, RawEnShipStatistics>>(
      join(rawEnPath, "EN/sharecfgdata/ship_data_statistics.json"),
    ),
    shipBreakout: readJson<Record<string, unknown>>(
      join(rawEnPath, "EN/sharecfgdata/ship_data_breakout.json"),
    ),
    shipDataGroup: readJson<Record<string, unknown>>(
      join(rawEnPath, "EN/ShareCfg/ship_data_group.json"),
    ),
    shipDataTrans: readJson<Record<string, unknown>>(
      join(rawEnPath, "EN/ShareCfg/ship_data_trans.json"),
    ),
    // Keyed by HULL TYPE id (plus a non-numeric "all" key). Carries the game's
    // own `team_type` — the authority for which fleet side a hull deploys on.
    shipDataByType: readJson<Record<string, RawEnShipDataByType>>(
      join(rawEnPath, "EN/ShareCfg/ship_data_by_type.json"),
    ),
    equipTemplate: readJson<Record<string, RawEnEquipTemplate>>(
      join(rawEnPath, "EN/sharecfgdata/equip_data_template.json"),
    ),
    equipStatistics: readJson<Record<string, RawEnEquipStatistics>>(
      join(rawEnPath, "EN/sharecfgdata/equip_data_statistics.json"),
    ),
    skill: readJson<Record<string, RawEnSkill>>(
      join(rawEnPath, "EN/ShareCfg/skill_data_template.json"),
    ),
    commit: rawEnEntry.resolvedCommit as string,
  };

  let fernando: LoadedSources["fernando"] = null;
  if (
    fernandoEntry &&
    fernandoEntry.localPath &&
    (fernandoEntry.status === "installed" ||
      fernandoEntry.status === "updated" ||
      fernandoEntry.status === "unchanged")
  ) {
    const fp = resolve(projectRoot, fernandoEntry.localPath);
    fernando = {
      ships: readJson<FernandoShip[]>(join(fp, "ship.json")),
      equipment: readJson<Record<string, FernandoEquipment>>(join(fp, "equipment.json")),
      skill: readJson<Record<string, FernandoSkill>>(join(fp, "skill.json")),
      commit: fernandoEntry.resolvedCommit as string,
    };
  }

  const lycoris = {
    shipList: readJson<LycorisShipListEntry[]>(join(lycorisDir, "data/ship-list.json")),
    ships: readJson<Record<string, LycorisShip>>(join(lycorisDir, "data/ships.json")),
    packageVersion: lycorisEntry.packageVersion as string,
  };

  return { manifest, mrlar, rawEn, fernando, lycoris };
}
