import { VIEWS, viewContext, viewHasHeaderSearch, type View } from "../lib/views.ts";

export type { View };

export function Header({
  view,
  onViewChange,
  query,
  onQueryChange,
  resultCount,
  totalCount,
}: {
  view: View;
  onViewChange: (v: View) => void;
  query: string;
  onQueryChange: (value: string) => void;
  resultCount: number;
  totalCount: number;
}): React.JSX.Element {
  const searching = query.trim() !== "";
  const noun = view === "ships" ? "ships" : "items";
  const showSearch = viewHasHeaderSearch(view);

  return (
    <header className="header">
      <div className="header__inner">
        <div className="header__brand">
          <span className="header__title">Azur Lane Advisor</span>
          <span className="header__context">{viewContext(view)}</span>
        </div>

        {/* Simple top-level view switch — no routing dependency. */}
        <nav className="tabs" aria-label="Views">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              className="tabs__tab"
              aria-current={view === v.id ? "page" : undefined}
              onClick={() => onViewChange(v.id)}
            >
              {v.label}
            </button>
          ))}
        </nav>

        {/* Fleets has its own search, inside the ship picker. */}
        {showSearch ? (
          <div className="header__tools">
            <div className="search">
              <label className="sr-only" htmlFor="catalog-search">
                {view === "ships"
                  ? "Search ships by name, alias, or ID"
                  : "Search equipment by name, alias, or ID"}
              </label>
              <input
                id="catalog-search"
                className="search__input"
                type="search"
                inputMode="search"
                autoComplete="off"
                spellCheck={false}
                placeholder="Search by name, alias, or ID…"
                value={query}
                onChange={(e) => onQueryChange(e.target.value)}
              />
              {searching ? (
                <button
                  type="button"
                  className="search__clear"
                  onClick={() => onQueryChange("")}
                  aria-label="Clear search"
                >
                  ×
                </button>
              ) : null}
            </div>

            <p className="header__count" aria-live="polite">
              <strong>{resultCount.toLocaleString()}</strong>
              <span className="header__count-label">
                {searching ? ` of ${totalCount.toLocaleString()} ${noun}` : ` ${noun}`}
              </span>
            </p>
          </div>
        ) : null}
      </div>
    </header>
  );
}
