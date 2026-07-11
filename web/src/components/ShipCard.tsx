import { forwardRef, useMemo } from "react";
import type { WebShip } from "../../../src/web-catalog/schemas.ts";
import type { ApiDockSummaryShip } from "../../../src/web-api/schemas.ts";
import { imageCandidates } from "../lib/image-candidates.ts";
import { FallbackImage } from "./FallbackImage.tsx";

/** Inline SVG, generated locally — no request, no bundled image file. */
export function PortraitPlaceholder({ name }: { name: string }): React.JSX.Element {
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w.charAt(0).toUpperCase())
    .join("");
  return (
    <div className="portrait__placeholder" role="img" aria-label={`No image available for ${name}`}>
      <svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">
        <path
          d="M32 12c-7 0-12 5-12 12 0 5 3 9 7 11-8 3-13 9-13 17h36c0-8-5-14-13-17 4-2 7-6 7-11 0-7-5-12-12-12Z"
          fill="currentColor"
          opacity="0.25"
        />
      </svg>
      <span className="portrait__initials">{initials}</span>
      <span className="portrait__nolabel">No image</span>
    </div>
  );
}

export const ShipCard = forwardRef<
  HTMLButtonElement,
  {
    ship: WebShip;
    /** Personal Dock state, from the account API. Never from the public catalog. */
    dock: ApiDockSummaryShip | null;
    selected: boolean;
    onOpen: () => void;
  }
>(function ShipCard({ ship, dock, selected, onOpen }, ref) {
  const candidates = useMemo(() => imageCandidates(ship), [ship]);
  const owned = dock !== null;

  return (
    <button
      ref={ref}
      type="button"
      className="card"
      data-rarity={ship.rarityCode}
      data-owned={owned ? "true" : undefined}
      aria-expanded={selected}
      aria-label={`${ship.name}, ${ship.rarity} ${ship.hull}${owned ? ", in your Dock" : ""}. Open details.`}
      onClick={onOpen}
    >
      <span className="card__portrait portrait">
        <FallbackImage
          candidates={candidates}
          alt=""
          className="portrait__img"
          fallback={<PortraitPlaceholder name={ship.name} />}
        />
        <span className="card__rarity">{ship.rarity}</span>

        {owned ? (
          <span className="card__dock">
            <span className="card__dock-flag">In Dock</span>
            {dock.level !== null ? <span className="card__dock-level">Lv {dock.level}</span> : null}
          </span>
        ) : null}
      </span>

      <span className="card__body">
        <span className="card__name" title={ship.name}>
          {ship.name}
        </span>
        <span className="card__meta">
          <span className="card__hull">{ship.hull}</span>
          <span className="card__dot" aria-hidden="true">
            ·
          </span>
          <span className="card__faction" title={ship.faction}>
            {ship.faction}
          </span>
        </span>
        <span className="card__id">
          <span className="sr-only">Canonical ID </span>
          {ship.id}
        </span>
      </span>
    </button>
  );
});
