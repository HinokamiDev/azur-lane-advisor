/**
 * Master data stores snake_case codes (`royal_navy`, `super_rare`) and hull
 * abbreviations (`cl`, `dd`). The browser records carry ready-to-render display
 * strings so the UI never has to know about master's code vocabulary.
 *
 * Every code below was read from the generated master data, not invented.
 */

/** Hull codes are already abbreviations — show them uppercase. */
const HULL_CODES = new Set([
  "ae", "ar", "bb", "bbv", "bc", "bm", "ca", "cb", "cl", "cv", "cvl", "dd",
  "ixm", "ixs", "ixv", "ss", "ssv",
]);

const RARITY_NAMES: Readonly<Record<string, string>> = {
  common_t2: "Common",
  rare: "Rare",
  elite: "Elite",
  super_rare: "Super Rare",
  ultra_rare: "Ultra Rare",
};

/** Codes that plain title-casing would mangle. */
const FACTION_OVERRIDES: Readonly<Record<string, string>> = {
  ssss: "SSSS",
  meta: "META",
  kizuna_ai: "Kizuna AI",
  to_love_ru: "To LOVE-Ru",
  bulin_universal: "Universal",
};

function titleCase(code: string): string {
  return code
    .split("_")
    .filter((w) => w.length > 0)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export function hullDisplay(code: string): string {
  if (HULL_CODES.has(code)) return code.toUpperCase();
  return titleCase(code);
}

export function rarityDisplay(code: string): string {
  return RARITY_NAMES[code] ?? titleCase(code);
}

export function factionDisplay(code: string): string {
  return FACTION_OVERRIDES[code] ?? titleCase(code);
}
