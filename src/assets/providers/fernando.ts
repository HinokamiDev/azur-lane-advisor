import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AssetError } from "../errors.ts";
import type { AssetCandidate } from "../schemas.ts";

/**
 * Fernando image provider — ship default paintings and skill icons.
 *
 * All knowledge of the Fernando file shapes lives here. Nothing outside this
 * module reads `ship_skin.json` / `skill_icon.json` or builds a Fernando URL.
 *
 * Verified against Fernando2603/AzurLane at the pinned commit:
 *   - `ship_skin.json` is keyed by CANONICAL ship id (gid). Each record has a
 *     `skins` map keyed by skin id, and the DEFAULT skin id is `gid * 10`
 *     (Belfast 20212 -> skin 202120). That default skin's `painting` is a
 *     complete https URL. This holds for all 750 ships Fernando covers.
 *   - `skill_icon.json` maps CANONICAL skill id -> complete https URL directly.
 *     It is keyed by skill id, NOT by master's `iconRef` (which lives in a
 *     different, deduplicated asset-id space).
 */

interface FernandoSkin {
  readonly painting?: unknown;
}

interface FernandoShipSkins {
  readonly skins?: Record<string, FernandoSkin> | undefined;
}

const SHIP_SKIN_REL = "ship_skin.json";
const SKILL_ICON_REL = "skill_icon.json";

export interface FernandoImageSource {
  painting(shipId: string): AssetCandidate | null;
  skillIcon(skillId: string): AssetCandidate | null;
}

function httpsUrl(v: unknown): string | null {
  return typeof v === "string" && v.startsWith("https://") ? v : null;
}

/** The default skin id is the canonical ship id times ten. Verified, not guessed. */
export function defaultSkinId(shipId: string): string | null {
  if (!/^\d+$/.test(shipId)) return null;
  return `${shipId}0`;
}

export function loadFernandoImageSource(clonePath: string): FernandoImageSource {
  const shipSkinPath = resolve(clonePath, SHIP_SKIN_REL);
  const skillIconPath = resolve(clonePath, SKILL_ICON_REL);

  for (const p of [shipSkinPath, skillIconPath]) {
    if (!existsSync(p)) {
      throw new AssetError(
        "missing-inputs",
        `Fernando source file not found at ${p}. Run \`npm run data:bootstrap\` first.`,
      );
    }
  }

  const shipSkins = JSON.parse(readFileSync(shipSkinPath, "utf8")) as Record<
    string,
    FernandoShipSkins
  >;
  const skillIcons = JSON.parse(readFileSync(skillIconPath, "utf8")) as Record<string, unknown>;

  return {
    painting(shipId) {
      const skinId = defaultSkinId(shipId);
      if (skinId === null) return null;
      const url = httpsUrl(shipSkins[shipId]?.skins?.[skinId]?.painting);
      if (url === null) return null;
      return {
        provider: "fernando",
        url,
        sourceRef: `fernando:${SHIP_SKIN_REL}#${shipId}.skins.${skinId}.painting`,
      };
    },

    skillIcon(skillId) {
      const url = httpsUrl(skillIcons[skillId]);
      if (url === null) return null;
      return {
        provider: "fernando",
        url,
        sourceRef: `fernando:${SKILL_ICON_REL}#${skillId}`,
      };
    },
  };
}
