# Architecture

Azur Lane Advisor is built in layered slices. Each layer has an explicit
input, an explicit output, and a clear owner. Layers below the current phase
are not implemented and are marked as such.

## Layer 1 — External upstream sources *(implemented, `data-integration` phase)*

Read-only shallow / partial / sparse clones of third-party Azur Lane data
repositories, plus one runtime library installed via npm. Clones live under
the top-level `external/` directory and are **gitignored** — nothing from
`external/` is ever committed.

- Bootstrap: `npm run data:bootstrap` (see `src/data-sources/bootstrap.ts`).
- Source configuration: `src/data-sources/config.ts`.
- Pinned commits, disk sizes, sparse paths: `data/manifests/upstream-sources.json`.
- Factual audit: `docs/data-source-audit.md`.

Rules:

- Adapters (future) read from these directories; they must not write to them.
- Adapters must be pinned to the exact commit recorded in the source manifest.
- Upstream schemas are discovered by reading the actual files in `external/`,
  not guessed. The audit reports what is actually there.

## Layer 2 — Generated normalized master data *(not implemented)*

Transformed, normalized game data written into `data/generated/`. This layer
will be:

- Deterministic — the same upstream commit pins produce byte-identical output.
- Provenance-carrying — every record links back to its source commit and
  file.
- Free of subjective judgment — no tier lists, no meta rankings.

## Layer 3 — Provenance and source manifests *(partially implemented)*

- Implemented: `data/manifests/upstream-sources.json` records source pins.
- Not implemented: per-field provenance tracking during normalization.
  Runtime provenance code will live in `src/provenance/`.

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
