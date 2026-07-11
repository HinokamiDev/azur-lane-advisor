# Azur Lane Advisor

A private, personal tool for maintaining a structured representation of an
Azur Lane account, and — in later phases — analyzing investments and
constructing fleets.

## Current status

**Phase:** `normalization`

Implemented:

- Project scaffold (strict TypeScript, Vitest, Zod).
- Upstream data-source bootstrap (`npm run data:bootstrap`).
- Factual per-source audit (`npm run data:audit`).
- **Normalized master data v1** (`npm run data:sync`) — ships, equipment,
  skills, augments; canonical IDs, source-ID mapping, field-level
  provenance, conflict / unmatched / invalid-reference reports.
- Data validation (`npm run data:validate`).
- Data lookup CLI (`npm run data:lookup`).

Not yet implemented:

- Personal account model, account screenshot import, OCR.
- Recommendation logic, tier lists, fleet construction.
- Any UI or interactive interface.

## Prerequisites

- Node.js `>=24`
- npm (bundled with Node)
- `git` on `PATH`
- Internet access for the first `npm run data:bootstrap`

The project uses a **project-local npm cache** (`.npm-cache/`), configured in
`.npmrc`. No global installation is required.

## Setup

```
npm install
```

## Data workflow

```
npm run data:bootstrap        # fetch or update external/ clones + upstream-sources.json
npm run data:sync             # regenerate data/generated/master/
npm run data:validate         # verify generated master data
```

Optional inspection:

```
npm run data:audit            # regenerate the per-source audit + Lycoris samples
```

## Lookup CLI

```
npm run data:lookup -- ship "Belfast"
npm run data:lookup -- ship "Bel"                    # alias
npm run data:lookup -- id ship 20212                 # by canonical id
npm run data:lookup -- id ship 202121                # by AzurLaneTools LB variant id
npm run data:lookup -- equipment "Beaver Squad Tag"
npm run data:lookup -- id equipment 500
npm run data:lookup -- id skill <skill-id>
npm run data:lookup -- id augment <augment-id>
```

The lookup reports ambiguity (multiple matches) instead of choosing
arbitrarily and exits non-zero if a query returns no matches.

## Verify

```
npm run typecheck
npm run test
npm run check                 # typecheck + test
```

## Directory overview

| Path | Purpose | Tracked? |
|------|---------|----------|
| `src/data-sources/` | Bootstrap + audit + source config | yes |
| `src/normalization/` | Zod schemas, catalogs, cross-source normalization, writer, sync, validate, lookup | yes |
| `src/config/` | Typed project configuration | yes |
| `src/provenance/`, `src/validation/` | Empty boundary modules for later phases | yes |
| `scripts/` | CLI entry points | yes |
| `tests/` | Vitest suites | yes |
| `docs/` | Architecture, per-source audit, master-data + precedence docs | yes |
| `schemas/` | Reserved | yes |
| `data/manifests/` | `upstream-sources.json`, `data-audit.json` | yes |
| `data/samples/upstream/lycoris/` | Verbatim Lycoris samples from the audit | yes |
| `data/generated/master/` | Normalized master data + reports + manifest | **no** (gitignored) |
| `data/cache/` | Reserved | no |
| `external/` | Read-only shallow / partial clones | no |
| `.npm-cache/` | Project-local npm cache | no |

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

## Documentation

- [`docs/architecture.md`](docs/architecture.md) — layered design.
- [`docs/data-sources.md`](docs/data-sources.md) — pointer + pinned sources.
- [`docs/data-source-audit.md`](docs/data-source-audit.md) — generated audit.
- [`docs/master-data.md`](docs/master-data.md) — schemas, canonical-ID policy, provenance, reports.
- [`docs/source-precedence.md`](docs/source-precedence.md) — per-field source precedence.
- [`docs/asset-capability-audit.md`](docs/asset-capability-audit.md) — what the project knows about images (audit only; no assets are fetched).

## Current limitations

- Stat scaling curves and retrofit-node graphs are not generated.
- `AzurLaneTools EN/GameCfg/` and most of `EN/sharecfgdata/` are still
  excluded from the sparse checkout (irrelevant to entity normalization).
- No ship / equipment / skin image binaries are fetched.
- MrLar's retrofit coverage is not guaranteed to be complete for every
  in-game retrofit.
- Lycoris coverage is not the ship-existence oracle: Alsace META is absent.
- Personal account state is out of scope.
