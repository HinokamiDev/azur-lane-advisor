import { useMemo, useState } from "react";
import type { WebShip } from "../../../src/web-catalog/schemas.ts";
import { imageCandidates } from "../lib/image-candidates.ts";

/**
 * Walks the candidate list one URL at a time. Only ever one request is in
 * flight per card — we never fire every candidate at once. When a candidate
 * fails we advance; when all have failed we show the generated placeholder
 * rather than the browser's broken-image icon.
 */
function useImageFallback(candidates: readonly string[]): {
  src: string | undefined;
  onError: () => void;
  exhausted: boolean;
} {
  const [index, setIndex] = useState(0);
  const exhausted = index >= candidates.length;
  return {
    src: exhausted ? undefined : candidates[index],
    onError: () => setIndex((i) => i + 1),
    exhausted,
  };
}

/** Inline SVG, generated locally — no request, no bundled image file. */
function Placeholder({ name }: { name: string }): React.JSX.Element {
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

export function ShipCard({ ship }: { ship: WebShip }): React.JSX.Element {
  const candidates = useMemo(() => imageCandidates(ship), [ship]);
  const { src, onError, exhausted } = useImageFallback(candidates);

  return (
    <article className="card" data-rarity={ship.rarityCode}>
      <div className="card__portrait portrait">
        {src === undefined ? (
          <Placeholder name={ship.name} />
        ) : (
          <img
            // Re-mounting on src change keeps the failure chain honest.
            key={src}
            className="portrait__img"
            src={src}
            alt={`Portrait of ${ship.name}`}
            loading="lazy"
            decoding="async"
            onError={onError}
          />
        )}
        <span className="card__rarity">{ship.rarity}</span>
      </div>

      <div className="card__body">
        <h2 className="card__name" title={ship.name}>
          {ship.name}
        </h2>
        <p className="card__meta">
          <span className="card__hull">{ship.hull}</span>
          <span className="card__dot" aria-hidden="true">
            ·
          </span>
          <span className="card__faction" title={ship.faction}>
            {ship.faction}
          </span>
        </p>
        <p className="card__id">
          <span className="sr-only">Canonical ID </span>
          {ship.id}
        </p>
      </div>

      {exhausted && candidates.length > 0 ? (
        <span className="sr-only">All image references for {ship.name} failed to load.</span>
      ) : null}
    </article>
  );
}
