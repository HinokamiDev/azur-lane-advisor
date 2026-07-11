# Azur Lane Advisor

A private, personal tool for maintaining a structured representation of an
Azur Lane account, and — in later phases — analyzing investments and
constructing fleets.

## Current status

**Phase:** `data-foundation` — project scaffold only.

Not yet implemented:

- Upstream data source integration
- Normalized master data (ships, equipment, skills, assets)
- Personal account model
- Recommendation logic, tier lists
- OCR, UI

## Prerequisites

- Node.js `>=24`
- npm (bundled with Node)

The project uses a **project-local npm cache** (`.npm-cache/`), configured in
`.npmrc`. No global installation is required.

## Setup

```
npm install
```

## Verify the scaffold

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
| `src/` | TypeScript source (config + empty boundary modules) | yes |
| `scripts/` | CLI entry points (placeholders only) | yes |
| `tests/` | Vitest suites | yes |
| `docs/` | Architecture and data-source notes | yes |
| `schemas/` | Future JSON Schema exports | yes |
| `data/manifests/` | Future pinned source manifests | yes |
| `data/samples/` | Future small test fixtures | yes |
| `data/cache/` | Ephemeral fetch cache | no |
| `data/generated/` | Normalized master output | no |
| `external/` | Read-only clones of upstream repos | no |
| `.npm-cache/` | Project-local npm cache | no |

## Data commands (placeholders)

The following scripts are wired up but not implemented. Each prints a
not-implemented message and exits non-zero:

- `npm run data:bootstrap`
- `npm run data:audit`
- `npm run data:sync`
- `npm run data:validate`

## Current limitations

- No upstream Azur Lane repositories have been downloaded or inspected.
- No domain types, schemas, or normalized data exist.
- The four `data:*` scripts do nothing yet by design.
