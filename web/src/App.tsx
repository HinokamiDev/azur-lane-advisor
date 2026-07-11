import { useEffect, useMemo, useState } from "react";
import type { WebShip } from "../../src/web-catalog/schemas.ts";
import { CatalogError, fetchCatalog } from "./lib/catalog.ts";
import { searchShips } from "./lib/search.ts";
import { PAGE_SIZE, remainingCount, visibleSlice } from "./lib/paging.ts";
import { Header } from "./components/Header.tsx";
import { ShipCard } from "./components/ShipCard.tsx";

type LoadState =
  | { status: "loading" }
  | { status: "ready"; ships: WebShip[] }
  | { status: "error"; message: string; hint: string };

export function App(): React.JSX.Element {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [query, setQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  useEffect(() => {
    let cancelled = false;
    fetchCatalog()
      .then((catalog) => {
        if (!cancelled) setState({ status: "ready", ships: catalog.ships });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message =
          err instanceof CatalogError ? err.message : "Could not load the ship catalog.";
        const hint =
          err instanceof CatalogError
            ? err.hint
            : "Run `npm run web:prepare` to generate it, then reload.";
        setState({ status: "error", message, hint });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const allShips = state.status === "ready" ? state.ships : [];

  const results = useMemo(() => searchShips(allShips, query), [allShips, query]);

  // A new search always starts from the first page again.
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [query]);

  const visible = visibleSlice(results, visibleCount);
  const remaining = remainingCount(results.length, visibleCount);

  return (
    <div className="app">
      <Header
        query={query}
        onQueryChange={setQuery}
        resultCount={results.length}
        totalCount={allShips.length}
      />

      <main className="main">
        {state.status === "loading" ? (
          <div className="state" role="status">
            <div className="state__spinner" aria-hidden="true" />
            <p className="state__title">Loading the ship catalog…</p>
          </div>
        ) : null}

        {state.status === "error" ? (
          <div className="state state--error" role="alert">
            <p className="state__title">{state.message}</p>
            <p className="state__body">{state.hint}</p>
          </div>
        ) : null}

        {state.status === "ready" && results.length === 0 ? (
          <div className="state" role="status">
            <p className="state__title">No ships match “{query.trim()}”.</p>
            <p className="state__body">Try part of a name, an alias like “Bel”, or a canonical ID.</p>
            <button type="button" className="button" onClick={() => setQuery("")}>
              Clear search
            </button>
          </div>
        ) : null}

        {state.status === "ready" && results.length > 0 ? (
          <>
            <ul className="grid">
              {visible.map((ship) => (
                <li key={ship.id} className="grid__item">
                  <ShipCard ship={ship} />
                </li>
              ))}
            </ul>

            {remaining > 0 ? (
              <div className="more">
                <button
                  type="button"
                  className="button button--primary"
                  onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                >
                  Load more
                </button>
                <p className="more__hint">
                  Showing {visible.length.toLocaleString()} of {results.length.toLocaleString()} ·{" "}
                  {remaining.toLocaleString()} more
                </p>
              </div>
            ) : (
              <p className="more__hint more__hint--end">
                Showing all {results.length.toLocaleString()} ships.
              </p>
            )}
          </>
        ) : null}
      </main>

      <footer className="footer">
        <p>
          Portraits load at display time from external, community-maintained image references.
          Nothing is downloaded or cached by this app, and provider coverage is incomplete — some
          ships have no image.
        </p>
        <p className="footer__muted">
          Azur Lane artwork belongs to its respective rights holders and is not licensed under this
          project’s GPL license.
        </p>
      </footer>
    </div>
  );
}
