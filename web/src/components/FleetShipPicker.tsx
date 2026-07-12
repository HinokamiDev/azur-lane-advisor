import { useMemo, useState } from "react";
import type { ApiFleetCandidates, ApiFleetShip } from "../../../src/web-api/schemas.ts";
import { excludedSummary, searchCandidates, type AliasLookup } from "../lib/fleet-ui.ts";
import { FallbackImage } from "./FallbackImage.tsx";
import { PortraitPlaceholder } from "./ShipCard.tsx";

/**
 * Pick a Dock ship for one position.
 *
 * ONLY the API's `compatible` list is selectable. The UI never decides
 * eligibility: `alreadyUsed` and `incompatible` are reported as counts so the
 * user knows why the list is short, and neither can be clicked.
 */
export function FleetShipPicker({
  candidates,
  saving,
  aliases,
  onPick,
  onCancel,
}: {
  candidates: ApiFleetCandidates;
  saving: boolean;
  aliases: AliasLookup;
  onPick: (shipId: string) => void;
  onCancel: () => void;
}): React.JSX.Element {
  const [query, setQuery] = useState("");

  // The API's ordering (level desc, name, id) is the default; search only filters.
  const results = useMemo(
    () => searchCandidates(candidates.compatible, query, aliases),
    [candidates.compatible, query, aliases],
  );
  const excluded = excludedSummary(candidates);
  const label = candidates.position.label;

  return (
    <div className="picker" role="group" aria-label={`Assign a ship to ${label}`}>
      <div className="picker__head">
        <span className="picker__title">Your compatible ships · {label}</span>
        <button type="button" className="button button--sm" onClick={onCancel}>
          Cancel
        </button>
      </div>

      {candidates.compatible.length > 0 ? (
        <div className="picker__search">
          <label className="sr-only" htmlFor="fleet-picker-search">
            Search your Dock by name, alias, or ID
          </label>
          <input
            id="fleet-picker-search"
            className="search__input"
            type="search"
            inputMode="search"
            autoComplete="off"
            spellCheck={false}
            placeholder="Search by name, alias, or ID…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      ) : null}

      {candidates.compatible.length === 0 ? (
        <p className="dock__hint">
          No ship in your Dock can stand in this position.
          {excluded.length === 0 ? " Add ships in the Ships tab." : ""}
        </p>
      ) : null}

      {candidates.compatible.length > 0 && results.length === 0 ? (
        <p className="dock__hint">No compatible ship matches “{query.trim()}”.</p>
      ) : null}

      {results.length > 0 ? (
        <ul className="picker__list">
          {results.map((ship) => (
            <li key={ship.shipId}>
              <button
                type="button"
                className="pick"
                disabled={saving}
                onClick={() => onPick(ship.shipId)}
              >
                <span className="pick__portrait">
                  <FallbackImage
                    candidates={ship.portraits}
                    alt=""
                    className="pick__portrait-img"
                    fallback={<PortraitPlaceholder name={ship.name ?? ship.shipId} />}
                  />
                </span>
                <span className="pick__text">
                  <span className="pick__name">{ship.name ?? ship.shipId}</span>
                  <span className="pick__sub">
                    {ship.hull ?? "—"}
                    {ship.level !== null ? ` · Lv ${ship.level}` : ""}
                    {` · ${ship.equippedCount}/5 equipped`}
                  </span>
                  {/* The canonical identity, in secondary text. */}
                  <span className="pick__copy">{ship.shipId}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {/* Factual, never a rule restated in the browser. */}
      {excluded.length > 0 ? (
        <ul className="picker__note">
          {excluded.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Exported for the fleet editor's own member rendering. */
export function shipSubtitle(ship: ApiFleetShip): string {
  const parts = [ship.hull ?? "—"];
  if (ship.level !== null) parts.push(`Lv ${ship.level}`);
  parts.push(`${ship.equippedCount}/5 equipped`);
  return parts.join(" · ");
}
