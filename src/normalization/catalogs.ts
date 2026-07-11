// Enum tables derived directly from MrLar's own TypeScript declarations at
// external/mrlar-azur-lane-data/types/common.d.ts and types/augments.d.ts.
// These are the same numeric codes used by Fernando and by AzurLaneTools EN
// raw game data (verified by inspection: Belfast hull=2, nation=2, rarity=5
// in every source).

export type Catalog = Record<number, string>;

export const HULL_TYPES: Catalog = {
  0: "unknown",
  1: "dd",
  2: "cl",
  3: "ca",
  4: "bc",
  5: "bb",
  6: "cvl",
  7: "cv",
  8: "ss",
  9: "cav",
  10: "bbv",
  11: "ct",
  12: "ar",
  13: "bm",
  14: "torpedo_ship",
  15: "cargo_ship",
  16: "bombing_ship",
  17: "ssv",
  18: "cb",
  19: "ae",
  20: "ddgv",
  21: "ddgm",
  22: "ixs",
  23: "ixv",
  24: "ixm",
  25: "special",
};

export const NATIONS: Catalog = {
  0: "universal",
  1: "eagle_union",
  2: "royal_navy",
  3: "sakura_empire",
  4: "iron_blood",
  5: "dragon_empery",
  6: "sardegna_empire",
  7: "northern_parliament",
  8: "iris_libre",
  9: "vichya_dominion",
  10: "iris_orthodoxy",
  11: "kingdom_of_tulipa",
  12: "liga_de_pedreria",
  94: "united_council",
  95: "x",
  96: "tempesta",
  97: "meta",
  98: "bulin_universal",
  99: "siren",
  101: "neptunia",
  102: "bilibili",
  103: "utawarerumono",
  104: "kizuna_ai",
  105: "hololive",
  106: "venus_vacation",
  107: "idolmaster",
  108: "ssss",
  109: "ryza",
  110: "senran_kagura",
  111: "to_love_ru",
  112: "black_rock_shooter",
  113: "yumia",
  114: "danmachi",
  115: "date_a_live",
};

// Collab nation IDs — used to classify collaboration ships without relying
// on name matching. Derived from the MrLar Nation type comments.
export const COLLAB_NATION_IDS: readonly number[] = [
  101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115,
];

export const RARITIES: Catalog = {
  1: "common_t1",
  2: "common_t2",
  3: "rare",
  4: "elite",
  5: "super_rare",
  6: "ultra_rare",
};

export const EQUIPMENT_TYPES: Catalog = {
  0: "unknown",
  1: "dd_gun",
  2: "cl_gun",
  3: "ca_gun",
  4: "bb_gun",
  5: "torpedo",
  6: "aa_gun",
  7: "fighter",
  8: "torpedo_bomber",
  9: "dive_bomber",
  10: "auxiliary",
  11: "cb_gun",
  12: "seaplane",
  13: "submarine_torpedo",
  14: "depth_charge",
  15: "asw_bomber",
  17: "asw_heli",
  18: "cargo",
  20: "missile",
  21: "aa_gun_fuze",
  99: "raid_bomber",
};

// MrLar SkillType (0-3).
export const SKILL_TYPES: Catalog = {
  0: "equip",
  1: "offensive",
  2: "defensive",
  3: "support",
};

// MrLar AugmentType (1-10).
export const AUGMENT_TYPES: Catalog = {
  1: "dd_ddgv_ddgm",
  2: "cl_ct",
  3: "cl_ct_ar",
  4: "ca_cb_cav_ae",
  5: "ca_cb_cav_bm_ae",
  6: "bb_bc_bbv",
  7: "cv_cvl",
  8: "ss_ssv",
  9: "ca_cl",
  10: "ixs_ixv_ixm",
};

// MrLar ship flags bitmap: BULIN, RETRO, RESEARCH, FATE, META.
// Documented in types/ships.d.ts.
export const SHIP_FLAG_BULIN = 1 << 0;
export const SHIP_FLAG_RETRO = 1 << 1;
export const SHIP_FLAG_RESEARCH = 1 << 2;
export const SHIP_FLAG_FATE = 1 << 3;
export const SHIP_FLAG_META = 1 << 4;

export function resolveCatalog(catalog: Catalog, id: number): { id: number; code: string } {
  const code = catalog[id] ?? "unknown";
  return { id, code };
}
