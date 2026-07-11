import { forwardRef } from "react";
import type { WebEquipment } from "../../../src/web-catalog/schemas.ts";
import { FallbackImage } from "./FallbackImage.tsx";

/** Inline SVG, generated locally — no request, no bundled image file. */
export function EquipmentPlaceholder({ name }: { name: string }): React.JSX.Element {
  return (
    <span
      className="eqicon__placeholder"
      role="img"
      aria-label={`No icon available for ${name}`}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path
          d="M4 8h16v3H4zM6 12h12v6H6zM10 4h4v4h-4z"
          fill="currentColor"
          opacity="0.3"
        />
      </svg>
    </span>
  );
}

export const EquipmentCard = forwardRef<
  HTMLButtonElement,
  {
    item: WebEquipment;
    /** How many PHYSICAL COPIES the user owns. From the account API, never the catalog. */
    ownedCount: number;
    selected: boolean;
    onOpen: () => void;
  }
>(function EquipmentCard({ item, ownedCount, selected, onOpen }, ref) {
  const owned = ownedCount > 0;

  return (
    <button
      ref={ref}
      type="button"
      className="eqcard"
      data-rarity={item.rarityCode}
      data-owned={owned ? "true" : undefined}
      aria-expanded={selected}
      aria-label={`${item.name}, ${item.rarity} ${item.type}${
        owned ? `, you own ${ownedCount}` : ""
      }. Open details.`}
      onClick={onOpen}
    >
      <span className="eqcard__top">
        <span className="eqicon">
          <FallbackImage
            candidates={item.icons}
            alt=""
            className="eqicon__img"
            fallback={<EquipmentPlaceholder name={item.name} />}
          />
        </span>
        {owned ? <span className="eqcard__owned">Owned ×{ownedCount}</span> : null}
      </span>

      <span className="eqcard__body">
        <span className="eqcard__name" title={item.name}>
          {item.name}
        </span>
        <span className="eqcard__meta">
          <span className="eqcard__type">{item.type}</span>
          <span className="card__dot" aria-hidden="true">
            ·
          </span>
          <span className="eqcard__faction" title={item.faction}>
            {item.faction}
          </span>
        </span>
        <span className="eqcard__foot">
          <span className="eqcard__rarity">{item.rarity}</span>
          <span className="eqcard__id">{item.id}</span>
        </span>
      </span>
    </button>
  );
});
