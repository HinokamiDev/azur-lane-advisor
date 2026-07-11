export type SourceCategory =
  | "runtime-library"
  | "source-repo"
  | "normalized-dataset"
  | "raw-game-data"
  | "parsed-data-and-assets";

export type CloneStrategy =
  | "npm-package"
  | "shallow-partial"
  | "shallow-partial-sparse";

export interface SourceConfig {
  readonly name: string;
  readonly category: SourceCategory;
  readonly url: string | null;
  readonly localPath: string | null;
  readonly required: boolean;
  readonly branch: string | null;
  readonly cloneStrategy: CloneStrategy;
  readonly sparsePaths: readonly string[] | null;
  readonly packageName: string | null;
  readonly packageVersion: string | null;
  readonly notes: string;
}

// Fernando sparse selection: root JSONs useful for ship / equipment / skill / meta
// metadata plus small documentation. Explicitly excludes:
//   - ship_wrapper.json (14 MB consolidated blob duplicating other files)
//   - voiceline.json / voicelink.json (13+ MB voice text — not needed here)
//   - images/  (tens of MB of PNGs, includes full skin artwork)
//   - audio/   (audio blobs)
const FERNANDO_SPARSE_PATHS = [
  "README.md",
  "docs/",
  "versions/",
  "attribute.json",
  "bgm.json",
  "bgm_link.json",
  "equipment.json",
  "equipment_icon.json",
  "equipment_skill.json",
  "hulltype.json",
  "meowfficer.json",
  "meowfficer_list.json",
  "meowfficer_talent.json",
  "meowfficer_talent_list.json",
  "nationality.json",
  "nationality_icon.json",
  "ship.json",
  "ship_skin.json",
  "ship_skin_list.json",
  "skill.json",
  "skill_icon.json",
  "skin.json",
  "skin_list.json",
  "unknown.json",
  "version.json",
] as const;

// AzurLaneTools sparse selection: EN server only, excluding EN/GameCfg/
// (180 MB of dungeon/story/buff internals not required for entity audit),
// and taking only the specific EN/sharecfgdata/ files required to validate
// equipment IDs (the rest of sharecfgdata is chapter/aircraft/barrage/bullet
// battle templates).
const AZURLANETOOLS_SPARSE_PATHS = [
  "README.md",
  "versions/",
  "EN/buffCfg.json",
  "EN/skillCfg.json",
  "EN/ShareCfg/",
  "EN/sharecfgdata/equip_data_template.json",
  "EN/sharecfgdata/equip_data_statistics.json",
  "EN/sharecfgdata/ship_data_template.json",
  "EN/sharecfgdata/ship_data_statistics.json",
  "EN/sharecfgdata/ship_data_breakout.json",
] as const;

export const LYCORIS_PACKAGE_NAME = "@lycoristech/azurapi";
export const LYCORIS_PACKAGE_VERSION = "0.1.0";

export const SOURCES: readonly SourceConfig[] = [
  {
    name: "lycoris-package",
    category: "runtime-library",
    url: null,
    localPath: null,
    required: true,
    branch: null,
    cloneStrategy: "npm-package",
    sparsePaths: null,
    packageName: LYCORIS_PACKAGE_NAME,
    packageVersion: LYCORIS_PACKAGE_VERSION,
    notes:
      "Runtime library installed via npm. Provides a synchronous local ship database with fuzzy search. See node_modules for actual files.",
  },
  {
    name: "lycoris-source",
    category: "source-repo",
    url: "https://github.com/iujab/Lycoris-AzurAPI.git",
    localPath: "external/lycoris-azurapi",
    required: true,
    branch: "main",
    cloneStrategy: "shallow-partial",
    sparsePaths: null,
    packageName: null,
    packageVersion: null,
    notes:
      "Source repository of the Lycoris library. Used for reading the library's own docs, schemas, and bundled data to correlate against the installed package.",
  },
  {
    name: "mrlar-azur-lane-data",
    category: "normalized-dataset",
    url: "https://github.com/MrLar/AzurLaneData.git",
    localPath: "external/mrlar-azur-lane-data",
    required: true,
    branch: "main",
    cloneStrategy: "shallow-partial",
    sparsePaths: null,
    packageName: null,
    packageVersion: null,
    notes:
      "Community-maintained normalized dataset. Broad entity coverage (ships, equipment, skills, augments, meowfficers, research, tech, skins, aliases, retrofit cost, drops, items, maps).",
  },
  {
    name: "azur-lane-tools-data",
    category: "raw-game-data",
    url: "https://github.com/AzurLaneTools/AzurLaneData.git",
    localPath: "external/azur-lane-tools-data",
    required: true,
    branch: "main",
    cloneStrategy: "shallow-partial-sparse",
    sparsePaths: AZURLANETOOLS_SPARSE_PATHS,
    packageName: null,
    packageVersion: null,
    notes:
      "Raw game configuration for the EN server. Sparse-checkout: EN/ShareCfg + top-level EN cfg files + versions/ + README, plus two individual files from EN/sharecfgdata/ (equip_data_template.json, equip_data_statistics.json) needed for equipment ID validation. EN/GameCfg/ (~180 MB) and the remainder of EN/sharecfgdata/ (~150 MB of chapter/aircraft/barrage/bullet templates) are intentionally excluded.",
  },
  {
    name: "fernando-azur-lane",
    category: "parsed-data-and-assets",
    url: "https://github.com/Fernando2603/AzurLane.git",
    localPath: "external/fernando-azur-lane",
    required: false,
    branch: "5.0.0",
    cloneStrategy: "shallow-partial-sparse",
    sparsePaths: FERNANDO_SPARSE_PATHS,
    packageName: null,
    packageVersion: null,
    notes:
      "Parsed JSON data. Sparse-checkout limited to root JSONs (ship, equipment, skill, skin, meowfficer, hulltype, nationality, bgm, version) plus docs/ and versions/. Explicitly excludes ship_wrapper.json (14 MB duplicate), voiceline.json/voicelink.json, images/, and audio/. Marked optional so bootstrap continues if this source fails.",
  },
] as const;
