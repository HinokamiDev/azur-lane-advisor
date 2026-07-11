import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WebEquipment } from "../../../src/web-catalog/schemas.ts";
import type { ApiInventorySummary } from "../../../src/web-api/schemas.ts";
import { CatalogError } from "../lib/catalog.ts";
import { fetchEquipmentCatalog } from "../lib/equipment-catalog.ts";
import { ApiError } from "../lib/api.ts";
import { fetchInventory } from "../lib/equipment-api.ts";
import { searchItems } from "../lib/search.ts";
import { PAGE_SIZE, remainingCount, visibleSlice } from "../lib/paging.ts";
import { EquipmentCard } from "./EquipmentCard.tsx";
import { EquipmentDetailPanel } from "./EquipmentDetailPanel.tsx";

type CatalogState =
  | { status: "loading" }
  | { status: "ready"; equipment: WebEquipment[] }
  | { status: "error"; message: string; hint: string };

/** The account API failing must never take the public catalog down with it. */
type InventoryState =
  | { status: "loading" }
  | { status: "ready"; summary: ApiInventorySummary }
  | { status: "error"; message: string };

export function EquipmentCatalog({
  query,
  onQueryChange,
  onResultCount,
}: {
  query: string;
  onQueryChange: (q: string) => void;
  onResultCount: (counts: { results: number; total: number }) => void;
}): React.JSX.Element {
  const [catalog, setCatalog] = useState<CatalogState>({ status: "loading" });
  const [inventory, setInventory] = useState<InventoryState>({ status: "loading" });
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [openId, setOpenId] = useState<string | null>(null);

  const cardRefs = useRef(new Map<string, HTMLButtonElement>());

  const loadInventory = useCallback(async () => {
    try {
      setInventory({ status: "ready", summary: await fetchInventory() });
    } catch (err) {
      setInventory({
        status: "error",
        message: err instanceof ApiError ? err.message : "The local account API is unavailable.",
      });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchEquipmentCatalog()
      .then((c) => {
        if (!cancelled) setCatalog({ status: "ready", equipment: c.equipment });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setCatalog({
          status: "error",
          message:
            err instanceof CatalogError ? err.message : "Could not load the equipment catalog.",
          hint:
            err instanceof CatalogError
              ? err.hint
              : "Run `npm run web:prepare` to generate it, then reload.",
        });
      });
    void loadInventory();
    return () => {
      cancelled = true;
    };
  }, [loadInventory]);

  const all = catalog.status === "ready" ? catalog.equipment : [];
  const results = useMemo(() => searchItems(all, query), [all, query]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [query]);

  useEffect(() => {
    onResultCount({ results: results.length, total: all.length });
  }, [results.length, all.length, onResultCount]);

  const visible = visibleSlice(results, visibleCount);
  const remaining = remainingCount(results.length, visibleCount);

  /** Owned physical-copy count, from the API — never from the generated catalog. */
  const ownedCount = (equipmentId: string): number =>
    inventory.status === "ready"
      ? (inventory.summary.byEquipmentId[equipmentId]?.length ?? 0)
      : 0;

  const closePanel = useCallback(() => {
    const id = openId;
    setOpenId(null);
    if (id !== null) cardRefs.current.get(id)?.focus();
  }, [openId]);

  return (
    <>
      {inventory.status === "error" ? (
        <p className="banner" role="alert">
          <strong>Inventory unavailable.</strong> {inventory.message} The catalog below still works.
        </p>
      ) : null}

      {catalog.status === "loading" ? (
        <div className="state" role="status">
          <div className="state__spinner" aria-hidden="true" />
          <p className="state__title">Loading the equipment catalog…</p>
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
          <p className="state__title">No equipment matches “{query.trim()}”.</p>
          <p className="state__body">Try part of a name, an alias, or a canonical ID.</p>
          <button type="button" className="button" onClick={() => onQueryChange("")}>
            Clear search
          </button>
        </div>
      ) : null}

      {catalog.status === "ready" && results.length > 0 ? (
        <>
          <ul className="grid grid--equipment">
            {visible.map((item) => (
              <li key={item.id} className="grid__item">
                <EquipmentCard
                  ref={(el) => {
                    if (el) cardRefs.current.set(item.id, el);
                    else cardRefs.current.delete(item.id);
                  }}
                  item={item}
                  ownedCount={ownedCount(item.id)}
                  selected={openId === item.id}
                  onOpen={() => setOpenId(item.id)}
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
              Showing all {results.length.toLocaleString()} items.
            </p>
          )}
        </>
      ) : null}

      {openId !== null ? (
        <EquipmentDetailPanel
          equipmentId={openId}
          onClose={closePanel}
          onInventoryChanged={loadInventory}
        />
      ) : null}
    </>
  );
}
