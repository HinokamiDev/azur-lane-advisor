# Azur Lane Advisor — Instructions for Claude

## Purpose

A private tool that maintains a structured, normalized representation of an
Azur Lane account (ships, equipment, skills, assets, etc.) so that later
phases can analyze investments and construct fleets. This is a personal
project — not a public library.

## Current phase

**data-integration** — upstream sources are fetched into `external/`,
recorded in `data/manifests/upstream-sources.json`, and inspected in
`docs/data-source-audit.md` / `data/manifests/data-audit.json`. Normalized
master data does not yet exist and must not be invented.

Do not begin master-data normalization, account modeling, recommendation
logic, OCR, tier lists, or UI work until an explicit later task requests it.

## Top-level directory responsibilities

- `src/config/` — typed project configuration, validated with Zod.
- `src/data-sources/` — **implemented**. Source config, bootstrap, audit,
  manifest Zod schemas, git helpers.
- `src/normalization/` — future transforms from upstream shapes to master data.
- `src/provenance/` — future per-field provenance tracking.
- `src/validation/` — future Zod schemas for upstream and normalized data.
- `scripts/` — CLI entry points (`data:bootstrap`, `data:audit`, plus
  placeholders `data:sync`, `data:validate`).
- `tests/` — Vitest suites; never depend on external repositories being
  freshly re-fetched.
- `docs/` — architecture and the generated data-source audit.
- `schemas/` — JSON Schema exports (later phase, empty).
- `data/manifests/` — `upstream-sources.json` (pins), `data-audit.json` (audit).
- `data/samples/upstream/` — tracked small verbatim samples.
- `data/cache/` — ephemeral fetch cache (gitignored, unused).
- `data/generated/` — normalized master output (gitignored, unused).
- `external/` — read-only shallow/partial clones (gitignored).

## Build, test, and data commands

- `npm install` — install locked dependencies.
- `npm run typecheck` — `tsc --noEmit` under strict TypeScript.
- `npm run test` — Vitest, single run.
- `npm run check` — typecheck + test.
- `npm run data:bootstrap` — fetch/update upstream sources; write
  `upstream-sources.json`. Safe to rerun.
- `npm run data:audit` — regenerate the audit + Lycoris samples from the
  currently checked-out clones. Safe to rerun.
- `npm run data:sync` / `npm run data:validate` — placeholders for the next
  phase; print not-implemented and exit non-zero.

Always run `npm run check` after any implementation change.

## Rules for handling upstream data

- **External repositories are read-only inputs.** Never modify files under
  `external/`.
- **External repositories live under the top-level `external/` directory** and
  are gitignored. Never commit their contents into this repository.
- **Never invent upstream paths, exports, schemas, IDs, or field names.**
  Before writing any adapter, open the actual upstream file(s) and read the
  declarations they contain. If a path or identifier is not confirmed by the
  actual file or the audit report, do not use it.
- **Rerun `npm run data:audit`** whenever a source's pinned commit changes,
  so the audit reflects real state.
- **Preserve provenance.** Every transformed record must carry (or be linked
  to) the source repository, commit hash, and file path from which it
  originated.
- **Never silently resolve source conflicts.** When two upstream sources
  disagree on the same field, surface the disagreement explicitly (in logs,
  in the manifest, or as an explicit reconciliation record). Do not pick a
  winner without recording the decision.
- **Subjective tier rankings do not belong in master game data.** Master
  data is what the game reports. Opinions (tier lists, meta rankings)
  belong in a separate, clearly labeled layer added in a later phase.
- **Personal account data must remain separate from master data.**
  Account state (which ships the user owns, levels, equipment slots) is
  never mixed into normalized master files.

## Source coverage notes (see `docs/data-source-audit.md` for full detail)

- Lycoris (`@lycoristech/azurapi`) — ships only, 752 records, provides
  fuzzy search. Missing: equipment, skills, augments, most catalogs.
- MrLar/AzurLaneData — richest normalized dataset; includes ships, equipment,
  skills, augments, skins, meowfficers, research, fleet tech, ship drops,
  ship aliases, ship retrofit cost.
- AzurLaneTools/AzurLaneData EN — raw game config; `EN/GameCfg/` and
  `EN/sharecfgdata/` are intentionally NOT sparse-checked out.
- Fernando2603/AzurLane 5.0.0 — parsed JSON; sparse-checkout excludes
  `ship_wrapper.json`, voice files, `images/`, and `audio/`. Optional source.

## After any implementation change

Run:

```
npm run typecheck
npm run test
```

Both must pass before the change is considered complete.

## What is intentionally not here yet

- Domain models for ships, equipment, skills, or assets.
- Normalized master data files under `data/generated/`.
- Cross-source reconciliation logic.
- OCR, tier lists, fleet recommendation, and any UI.
- Any personal account data.

Do not add any of the above until an explicit task authorizes it.
