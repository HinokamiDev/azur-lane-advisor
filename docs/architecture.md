# Architecture

Azur Lane Advisor is built in layered slices. Each layer has an explicit
input, an explicit output, and a clear owner. Layers below the current phase
are not implemented and are marked as such.

## Layer 1 — External upstream sources *(implemented)*

Read-only shallow / partial / sparse clones of third-party Azur Lane data
repositories, plus one runtime library installed via npm. Clones live under
the top-level `external/` directory and are **gitignored**.

- Bootstrap: `npm run data:bootstrap` (see `src/data-sources/bootstrap.ts`).
- Source configuration: `src/data-sources/config.ts`.
- Pinned commits, disk sizes, sparse paths: `data/manifests/upstream-sources.json`.
- Factual per-source audit: `docs/data-source-audit.md`.

## Layer 2 — Generated normalized master data *(implemented, v1)*

Deterministic, provenance-carrying normalized game data for ships,
equipment, skills, and augments. Written to `data/generated/master/` by
`npm run data:sync`. Directory is gitignored — the source of truth is the
code plus pinned upstream commits.

- Schemas: `src/normalization/schemas.ts`.
- Cross-source mapping + normalization: `src/normalization/normalize.ts`.
- Deterministic writer: `src/normalization/writer.ts`.
- Canonical identity, provenance policy, precedence rules:
  [`master-data.md`](./master-data.md), [`source-precedence.md`](./source-precedence.md).

Explicitly NOT in v1: stat scaling curves, retrofit-node graphs, fleet-tech
cross-ship comparisons, skin catalogs beyond ID references, asset binaries.

## Layer 3 — Provenance and source manifests *(partially implemented)*

- Implemented: `data/manifests/upstream-sources.json` (source pins),
  `data/generated/master/manifest.json` (schema version, source pins,
  counts, sha256 hashes), and per-field `FieldProvenance` on every
  normalized record.
- Not yet implemented: standalone `src/provenance/` runtime helpers. All
  provenance today is inline in the normalizer.

## Layer 4 — Personal account data *(not implemented)*

The user's own account state — owned ships, levels, equipment loadouts —
stored separately from master data. Account data never leaks into master
data, and master data never assumes account state.

## Layer 5 — Recommendation knowledge *(not implemented)*

Subjective analysis: fleet composition heuristics, investment priority,
tier-list-like rankings. Kept as an explicitly separate, opinionated layer
that consumes master data and account data.

## Layer 6 — Application / interface layers *(not implemented)*

CLI or UI on top of the layers above. Not scoped in this project until far
later.

## Data commands

| Command | Purpose | Reads | Writes |
|---|---|---|---|
| `data:bootstrap` | Fetch / update upstream clones | GitHub, npm | `external/`, `data/manifests/upstream-sources.json` |
| `data:audit` | Factual per-source audit + samples | `external/`, `node_modules/@lycoristech/azurapi` | `docs/data-source-audit.md`, `data/manifests/data-audit.json`, `data/samples/upstream/lycoris/` |
| `data:sync` | Normalize into master data | `external/`, `node_modules/@lycoristech/azurapi`, manifest | `data/generated/master/**` |
| `data:validate` | Verify generated master data | `data/generated/master/**` | — |
| `data:lookup` | Query the generated master data | `data/generated/master/**` | stdout |
