# Azur Lane Advisor

A private, personal tool for maintaining a structured representation of an
Azur Lane account, and — in later phases — analyzing investments and
constructing fleets.

## Current status

**Phase:** `data-integration`

Implemented:

- Project scaffold (strict TypeScript, Vitest, Zod)
- Upstream data-source bootstrap (`npm run data:bootstrap`)
- Upstream data-source audit (`npm run data:audit`)
- Pinned source manifest at `data/manifests/upstream-sources.json`
- Factual per-source audit at `docs/data-source-audit.md` and
  `data/manifests/data-audit.json`

Not yet implemented:

- Normalized master data (ships, equipment, skills, augments, skins…)
- Personal account model
- Recommendation logic, tier lists
- OCR, UI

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

## Fetch upstream data sources

```
npm run data:bootstrap
```

Downloads or updates upstream repositories into `external/` using shallow +
partial + (where configured) sparse clones, then writes
`data/manifests/upstream-sources.json` with the exact resolved commit hashes
and disk sizes. Safe to rerun. Fernando is treated as optional and can be
skipped if its clone fails.

## Audit upstream data

```
npm run data:audit
```

Reads the local clones + installed Lycoris package, generates a
machine-readable audit at `data/manifests/data-audit.json` and a
human-readable summary at `docs/data-source-audit.md`, and saves small
per-ship samples from the Lycoris API under
`data/samples/upstream/lycoris/`.

## Verify

```
npm run typecheck
npm run test
```

Or both together:

```
npm run check
```

## Directory overview

| Path | Purpose | Tracked? |
|------|---------|----------|
| `src/data-sources/` | Bootstrap + audit implementations, source config, Zod schemas | yes |
| `src/config/` | Typed project configuration | yes |
| `src/normalization/`, `src/provenance/`, `src/validation/` | Empty boundary modules (later phases) | yes |
| `scripts/` | CLI entry points (`data:bootstrap`, `data:audit`, placeholders) | yes |
| `tests/` | Vitest suites | yes |
| `docs/` | Architecture, data-source audit | yes |
| `data/manifests/` | `upstream-sources.json`, `data-audit.json` | yes |
| `data/samples/upstream/lycoris/` | Small verbatim samples from the Lycoris API | yes |
| `data/cache/`, `data/generated/` | Reserved for later phases | no |
| `external/` | Read-only shallow/partial clones of upstream repos | no |
| `.npm-cache/` | Project-local npm cache | no |

## Data commands

Working:

- `npm run data:bootstrap` — fetch/update upstream sources, write source manifest.
- `npm run data:audit` — inspect actual contents, write audit + samples.

Placeholders (print a not-implemented message, exit non-zero):

- `npm run data:sync`
- `npm run data:validate`

## Current limitations

- No normalized master data has been generated. `docs/data-source-audit.md`
  reports observed shapes but does not resolve conflicts across sources.
- `AzurLaneTools EN/GameCfg/` (~180 MB) and `EN/sharecfgdata/` (~156 MB) are
  intentionally excluded from the sparse checkout. See
  `docs/data-source-audit.md` for details.
- No ship / equipment / skin image binaries are downloaded. Sources reference
  icons and thumbnails by URL or path only.
