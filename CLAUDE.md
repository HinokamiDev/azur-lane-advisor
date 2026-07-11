# Azur Lane Advisor — Instructions for Claude

## Purpose

A private tool that maintains a structured, normalized representation of an
Azur Lane account (ships, equipment, skills, assets, etc.) so that later
phases can analyze investments and construct fleets. This is a personal
project — not a public library.

## Current phase

**data-foundation** — project scaffold only. No upstream sources have been
downloaded. No domain data models exist yet. Do not begin data integration,
normalization, account modeling, or UI work until an explicit later task
requests it.

## Top-level directory responsibilities

- `src/config/` — typed project configuration, validated with Zod.
- `src/data-sources/` — future adapters for read-only upstream repositories.
- `src/normalization/` — future transforms from upstream shapes to master data.
- `src/provenance/` — future source manifests, commit hashes, per-field origin.
- `src/validation/` — future Zod schemas for upstream and normalized data.
- `scripts/` — CLI entry points (currently only a not-implemented stub).
- `tests/` — Vitest suites; never depend on external repositories.
- `docs/` — architecture and data-source notes.
- `schemas/` — JSON Schema exports of runtime Zod schemas (later phase).
- `data/manifests/` — pinned upstream source manifests (later phase).
- `data/samples/` — small, tracked fixtures for tests (later phase).
- `data/cache/` — ephemeral fetch cache (gitignored).
- `data/generated/` — normalized master output (gitignored).
- `external/` — clones of upstream repositories (gitignored, read-only).

## Build and test commands

- `npm install` — install locked dependencies.
- `npm run typecheck` — `tsc --noEmit` under strict TypeScript.
- `npm run test` — Vitest, single run.
- `npm run test:watch` — Vitest in watch mode.
- `npm run check` — typecheck + test.
- `npm run data:bootstrap|audit|sync|validate` — placeholders; each prints a
  not-implemented message and exits with a non-zero status.

Always run `npm run check` after any implementation change.

## Rules for handling upstream data (binding on future phases)

- **External repositories are read-only inputs.** Never modify files inside
  `external/`.
- **External repositories live under the top-level `external/` directory** and
  are gitignored. Never commit their contents into this repository.
- **Never invent upstream paths, exports, schemas, IDs, or field names.**
  Before writing any adapter, open the actual upstream file(s) and read the
  declarations they contain. If a path or identifier is not confirmed by the
  actual file, do not use it.
- **No source downloads are allowed until a later explicit task.** Do not
  clone, fetch, curl, or otherwise pull upstream data during earlier phases.
- **Preserve provenance.** Every transformed record must carry (or be
  linked to) the source repository, commit hash, and file path from which
  it originated.
- **Never silently resolve source conflicts.** When two upstream sources
  disagree on the same field, surface the disagreement explicitly (in
  logs, in the manifest, or as an explicit reconciliation record). Do not
  pick a winner without recording the decision.
- **Subjective tier rankings do not belong in master game data.** Master
  data is what the game reports. Opinions (tier lists, meta rankings)
  belong in a separate, clearly labeled layer added in a later phase.
- **Personal account data must remain separate from master data.**
  Account state (which ships the user owns, levels, equipment slots) is
  never mixed into normalized master files.

## After any implementation change

Run:

```
npm run typecheck
npm run test
```

Both must pass before the change is considered complete.

## What is intentionally not here yet

- Domain models for ships, equipment, skills, or assets.
- Any code that reads or writes upstream data.
- OCR, tier lists, fleet recommendation, and any UI.
- Any personal account data.

Do not add any of the above until an explicit task authorizes it.
