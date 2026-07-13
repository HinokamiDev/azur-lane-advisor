import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WebShip } from "../../src/web-catalog/schemas.ts";
import type { ApiDockSummaryShip } from "../../src/web-api/schemas.ts";
import { CatalogError, fetchCatalog } from "./lib/catalog.ts";
import { ApiError, fetchAccountStatus } from "./lib/api.ts";
import { searchShips } from "./lib/search.ts";
import { PAGE_SIZE, remainingCount, visibleSlice } from "./lib/paging.ts";
import { Header, type View } from "./components/Header.tsx";
import { ShipCard } from "./components/ShipCard.tsx";
import { ShipDetailPanel } from "./components/ShipDetailPanel.tsx";
import { EquipmentCatalog } from "./components/EquipmentCatalog.tsx";
import { FleetsView } from "./components/FleetsView.tsx";
import { AdvisorView } from "./components/AdvisorView.tsx";

type CatalogState =
  | { status: "loading" }
  | { status: "ready"; ships: WebShip[] }
  | { status: "error"; message: string; hint: string };

/** The account API failing must never take the public catalog down with it. */
type AccountState =
  | { status: "loading" }
  | { status: "ready"; byShipId: Map<string, ApiDockSummaryShip> }
  | { status: "error"; message: string };

export function App(): React.JSX.Element {
  const [view, setView] = useState<View>("ships");
  /** Equipment and Fleets are mounted on first visit and then KEPT mounted, so
   *  switching tabs never loses a catalog's search state or an open fleet. */
  const [equipmentVisited, setEquipmentVisited] = useState(false);
  const [fleetsVisited, setFleetsVisited] = useState(false);
  const [advisorVisited, setAdvisorVisited] = useState(false);

  const [catalog, setCatalog] = useState<CatalogState>({ status: "loading" });
  const [account, setAccount] = useState<AccountState>({ status: "loading" });

  // One query per view, so switching tabs does not clobber the other's search.
  const [shipQuery, setShipQuery] = useState("");
  const [equipQuery, setEquipQuery] = useState("");
  const [equipCounts, setEquipCounts] = useState({ results: 0, total: 0 });

  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [openShipId, setOpenShipId] = useState<string | null>(null);

  const cardRefs = useRef(new Map<string, HTMLButtonElement>());

  const loadAccount = useCallback(async () => {
    try {
      const status = await fetchAccountStatus();
      setAccount({
        status: "ready",
        byShipId: new Map(status.ships.map((s) => [s.shipId, s])),
      });
    } catch (err) {
      setAccount({
        status: "error",
        message: err instanceof ApiError ? err.message : "The local account API is unavailable.",
      });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchCatalog()
      .then((c) => {
        if (!cancelled) setCatalog({ status: "ready", ships: c.ships });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setCatalog({
          status: "error",
          message: err instanceof CatalogError ? err.message : "Could not load the ship catalog.",
          hint:
            err instanceof CatalogError
              ? err.hint
              : "Run `npm run web:prepare` to generate it, then reload.",
        });
      });
    void loadAccount();
    return () => {
      cancelled = true;
    };
  }, [loadAccount]);

  const allShips = catalog.status === "ready" ? catalog.ships : [];
  const results = useMemo(() => searchShips(allShips, shipQuery), [allShips, shipQuery]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [shipQuery]);

  const visible = visibleSlice(results, visibleCount);
  const remaining = remainingCount(results.length, visibleCount);

  const dockFor = (shipId: string): ApiDockSummaryShip | null =>
    account.status === "ready" ? (account.byShipId.get(shipId) ?? null) : null;

  const closePanel = useCallback(() => {
    const id = openShipId;
    setOpenShipId(null);
    if (id !== null) cardRefs.current.get(id)?.focus();
  }, [openShipId]);

  const switchView = (next: View): void => {
    if (next === "equipment") setEquipmentVisited(true);
    if (next === "fleets") setFleetsVisited(true);
    if (next === "advisor") setAdvisorVisited(true);
    setView(next);
  };

  const shipsView = view === "ships";

  /**
   * Aliases for the fleet ship picker. They are NOT part of the fleet API — they
   * come from the public ship catalog the Ships tab already loads, so the picker
   * still searches by name and canonical id if the catalog is unavailable.
   */
  const aliasesById = useMemo(() => {
    const map = new Map<string, readonly string[]>();
    for (const ship of allShips) map.set(ship.id, ship.aliases);
    return map;
  }, [allShips]);
  const aliasLookup = useCallback(
    (shipId: string): readonly string[] => aliasesById.get(shipId) ?? [],
    [aliasesById],
  );

  return (
    <div className="app">
      <Header
        view={view}
        onViewChange={switchView}
        query={shipsView ? shipQuery : equipQuery}
        onQueryChange={shipsView ? setShipQuery : setEquipQuery}
        resultCount={shipsView ? results.length : equipCounts.results}
        totalCount={shipsView ? allShips.length : equipCounts.total}
      />

      <main className="main">
        <div hidden={!shipsView}>
          {account.status === "error" ? (
            <p className="banner" role="alert">
              <strong>Personal Dock unavailable.</strong> {account.message} The catalog below still
              works.
            </p>
          ) : null}

          {catalog.status === "loading" ? (
            <div className="state" role="status">
              <div className="state__spinner" aria-hidden="true" />
              <p className="state__title">Loading the ship catalog…</p>
            </div>
          ) : null}

          {catalog.status === "error" ? (
            <div className="state state--error" role="alert">
              <p className="state__title">{catalog.message}</p>
              <p className="state__body">{catalog.hint}</p>
            </div>
          ) : null}

          {catalog.status === "ready" && results.length === 0 ? (
            <div className="state" role="status">
              <p className="state__title">No ships match “{shipQuery.trim()}”.</p>
              <p className="state__body">
                Try part of a name, an alias like “Bel”, or a canonical ID.
              </p>
              <button type="button" className="button" onClick={() => setShipQuery("")}>
                Clear search
              </button>
            </div>
          ) : null}

          {catalog.status === "ready" && results.length > 0 ? (
            <>
              <ul className="grid">
                {visible.map((ship) => (
                  <li key={ship.id} className="grid__item">
                    <ShipCard
                      ref={(el) => {
                        if (el) cardRefs.current.set(ship.id, el);
                        else cardRefs.current.delete(ship.id);
                      }}
                      ship={ship}
                      dock={dockFor(ship.id)}
                      selected={openShipId === ship.id}
                      onOpen={() => setOpenShipId(ship.id)}
                    />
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
        </div>

        {equipmentVisited ? (
          <div hidden={view !== "equipment"}>
            <EquipmentCatalog
              query={equipQuery}
              onQueryChange={setEquipQuery}
              onResultCount={setEquipCounts}
            />
          </div>
        ) : null}

        {/* A fleet API failure stays inside this view — the catalogs above still render. */}
        {fleetsVisited ? (
          <div hidden={view !== "fleets"}>
            <FleetsView aliases={aliasLookup} />
          </div>
        ) : null}

        {/* Read-only: the advisor analyzes the saved fleets, it never edits them. */}
        {advisorVisited ? (
          <div hidden={view !== "advisor"}>
            <AdvisorView />
          </div>
        ) : null}
      </main>

      <footer className="footer">
        <p>
          Portraits and icons load at display time from external, community-maintained image
          references. Nothing is downloaded or cached by this app, and provider coverage is
          incomplete — some ships and items have no image.
        </p>
        <p className="footer__muted">
          Azur Lane artwork belongs to its respective rights holders and is not licensed under this
          project’s GPL license. Personal Dock and inventory data stay on this machine.
        </p>
      </footer>

      {openShipId !== null ? (
        <ShipDetailPanel shipId={openShipId} onClose={closePanel} onDockChanged={loadAccount} />
      ) : null}
    </div>
  );
}
