import type { WebShip } from "../../../src/web-catalog/schemas.ts";

/**
 * The ordered image sequence for one ship card.
 *
 * Thumbnails first (small, and what a grid card actually wants), then paintings
 * as a fallback only. Paintings can be ~840 KB, so a painting is only ever
 * requested after every thumbnail has failed or when there is no thumbnail at
 * all — and, because the <img> is lazy, only once the card is on screen.
 *
 * Provider order WITHIN each group is decided by the asset resolver at prepare
 * time and is preserved verbatim here. The web app never builds a provider URL.
 *
 * An empty result is normal: the card renders a generated placeholder.
 */
export function imageCandidates(ship: Pick<WebShip, "thumbnails" | "paintings">): string[] {
  return [...ship.thumbnails, ...ship.paintings];
}
