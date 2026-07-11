# Architecture

Azur Lane Advisor is built in layered slices. Each layer has an explicit
input, an explicit output, and a clear owner. Layers below the current phase
are not implemented and are marked as such.

## Layer 1 — External upstream sources *(not implemented)*

Read-only clones of third-party Azur Lane data repositories. These live under
the top-level `external/` directory and are **gitignored** — nothing from
`external/` is ever committed to this repository.

Rules:

- Adapters may read from these directories.
- Adapters may not write to these directories.
- Adapters must be pinned to a specific commit of each upstream repository.
- Upstream repository schemas must be discovered by reading the actual files
  in `external/`, not guessed.

## Layer 2 — Generated normalized master data *(not implemented)*

Transformed, normalized game data (ships, equipment, skills, assets, etc.)
written into `data/generated/`. This layer is:

- Deterministic — the same upstream commit pins produce byte-identical output.
- Provenance-carrying — every record links back to its source commit and file.
- Free of subjective judgment — no tier lists, no meta rankings.

## Layer 3 — Provenance and source manifests *(not implemented)*

Pinned source manifests in `data/manifests/` capturing:

- source name and URL,
- pinned commit hash,
- sparse-checkout paths,
- fetch timestamp,
- content checksums.

Runtime provenance code lives in `src/provenance/`.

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

## Current phase — `data-foundation`

Only the project scaffold, typed configuration, Zod runtime validation, and
test setup exist. Layers 1–6 above are placeholders.
