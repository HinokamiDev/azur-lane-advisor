export function Header({
  query,
  onQueryChange,
  resultCount,
  totalCount,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  resultCount: number;
  totalCount: number;
}): React.JSX.Element {
  const searching = query.trim() !== "";

  return (
    <header className="header">
      <div className="header__inner">
        <div className="header__brand">
          <span className="header__title">Azur Lane Advisor</span>
          <span className="header__context">Ship Catalog</span>
        </div>

        <div className="header__tools">
          <div className="search">
            <label className="sr-only" htmlFor="ship-search">
              Search ships by name, alias, or ID
            </label>
            <input
              id="ship-search"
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
              {searching ? ` of ${totalCount.toLocaleString()} ships` : " ships"}
            </span>
          </p>
        </div>
      </div>
    </header>
  );
}
