# Azur Lane Advisor

A local-first, open-source companion for **Azur Lane**. It normalizes the
game's own ship, equipment, and skill data from open community sources into a
single, provenance-tracked dataset — then gives you a local web UI to track
your own Dock, inventory, and fleets against it, with explainable (not
black-box) suggestions for what to improve.

Everything runs on your machine. No login, no account system, no telemetry,
no cloud service — your personal data never leaves `.local/`.

## Why this exists

Most Azur Lane tools either hardcode game knowledge that goes stale, or turn
your account into a black-box score. This project takes a different approach:

- **Nothing is guessed.** Every normalized fact carries **provenance** back to
  the upstream source file it came from. Where the data doesn't support a
  claim (e.g. level-scaling stats, or a skill's exact trigger), the tool says
  so explicitly instead of inventing a number.
- **Advisor output is explainable, not a score.** Recommendations are broken
  into named parts (applied stats, level, loadout, buffs) and every assumption
  behind them is stated on the recommendation itself — it's a heuristic, not
  an optimizer.
- **Your account data stays yours.** It's a plain local JSON file. There's no
  server to trust and nothing to sync.

## What it does today

- **Normalized master data** for ~877 ships, ~928 equipment items, and
  ~3,100 skills — merged from multiple open upstream datasets with
  conflict/unmatched reporting, not a single trusted source.
- **A local web UI** (`npm run web:dev`) to browse the full catalog, track
  your Dock (owned ships, levels, skills), manage equipment as individual
  physical copies with real enhancement levels, assign loadouts validated
  against each ship's real slots, and build manual fleet templates.
- **Advisor v0** — an explainable heuristic that flags weak spots in your
  saved fleets and suggests Dock candidates for empty positions, with the
  reasoning shown, not hidden.
- **CLI equivalents for everything** — data sync/validate/lookup, and a
  personal Dock tracker with guided review sessions for auditing your roster.

Not yet implemented: submarine fleets, weapon DPS / best-in-slot math, fleet
optimization, screenshot/OCR import, tier lists. See
[Current limitations](docs/user-guide.md#current-limitations) for the full,
honest list.

**Full feature reference:** [docs/user-guide.md](docs/user-guide.md).

## Quick start

```
git clone <this-repo>
cd azur-lane-advisor
npm install
npm run data:bootstrap    # clone pinned upstream data sources (first run only)
npm run data:sync         # build the normalized master dataset
npm run web:dev           # start the local web UI
```

Open the URL Vite prints (defaults to `http://localhost:5173`).

## Prerequisites

- Node.js `>=24`
- npm (bundled with Node)
- `git` on `PATH`
- Internet access for the first `npm run data:bootstrap`

The project uses a project-local npm cache (`.npm-cache/`, configured in
`.npmrc`) — no global installation required.

## Documentation

- [docs/user-guide.md](docs/user-guide.md) — the full feature reference: every
  command, every tab, every documented invariant and limitation.
- [docs/architecture.md](docs/architecture.md) — layered design.
- [docs/data-sources.md](docs/data-sources.md) — pointer + pinned upstream sources.
- [docs/data-source-audit.md](docs/data-source-audit.md) — generated per-source audit.
- [docs/master-data.md](docs/master-data.md) — schemas, canonical-ID policy, provenance, reports.
- [docs/source-precedence.md](docs/source-precedence.md) — per-field source precedence.
- [docs/asset-capability-audit.md](docs/asset-capability-audit.md) — what the project knows about images (audit only; no assets are fetched).
- [docs/open-source-distribution.md](docs/open-source-distribution.md) — what this project publishes, what it doesn't, and why.

## Verify

```
npm run typecheck
npm run test
npm run check                 # typecheck + test
```

## License

The application source code is licensed **GPL-3.0-only** — see
[`LICENSE`](LICENSE).

Azur Lane and all related copyrights and assets are the property of Manjuu,
Xiamen Yongshi, and Yostar Inc. respectively. This is an unofficial,
non-commercial fan project, not affiliated with them. Game names, artwork,
icons, and other assets are **not** relicensed under GPL by this project.

- [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) — per-dependency and
  per-source license status, including sources whose license could not be
  confirmed.
- [`docs/open-source-distribution.md`](docs/open-source-distribution.md) —
  what is and is not distributed, and why.
