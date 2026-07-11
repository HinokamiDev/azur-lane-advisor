# Azur Lane Advisor — Instructions for Claude

## Purpose

A private tool that maintains a structured, normalized representation of an
Azur Lane account (ships, equipment, skills, assets, etc.) so that later
phases can analyze investments and construct fleets.

## Current phase

**normalization** — normalized master data (`data/generated/master/`) is
produced by `npm run data:sync` from pinned upstream clones under
`external/` and the installed Lycoris package. Master data is deterministic
and provenance-carrying.

Do not begin account modeling, screenshot import, OCR, recommendation logic,
tier lists, or UI work until an explicit later task requests it.

## Top-level directory responsibilities

- `src/config/` — typed project configuration, validated with Zod.
- `src/data-sources/` — bootstrap + audit + source manifest for upstream data.
- `src/normalization/` — **implemented**. Zod schemas, cross-source mapping,
  normalization, deterministic writer, sync / validate / lookup.
- `src/provenance/`, `src/validation/` — empty boundary modules (later phases).
- `scripts/` — CLI entry points.
- `tests/` — Vitest suites.
- `docs/` — architecture, per-source audit, master-data + precedence docs,
  open-source distribution boundaries.
- `schemas/` — reserved.
- `data/manifests/` — `upstream-sources.json`, `data-audit.json`.
- `data/samples/upstream/` — verbatim upstream samples.
- `data/generated/master/` — normalized output, **gitignored**.
- `external/` — read-only shallow / partial clones (gitignored).

## Commands

- `npm install` — install locked dependencies.
- `npm run typecheck` / `npm run test` / `npm run check` — verification.
- `npm run data:bootstrap` — fetch / update upstream clones.
- `npm run data:audit` — factual per-source audit.
- `npm run data:sync` — regenerate normalized master data.
- `npm run data:validate` — verify generated master data.
- `npm run data:lookup` — query master data.

Always run `npm run check` after any implementation change.

## Rules for handling data

- **External repositories are read-only inputs.** Never modify files under
  `external/`. Never commit them.
- **Never invent upstream paths, exports, schemas, IDs, or field names.**
  Open the actual upstream files first. The `data/manifests/data-audit.json`
  and `docs/data-source-audit.md` are generated from real inspection, but
  they are snapshots — for anything load-bearing, re-verify against the
  files in `external/` or `node_modules/@lycoristech/azurapi/`.
- **Do not derive ship variant type from a name substring.** Retrofit,
  research, collaboration, μ-series, little form, and META classification
  are all derived from structured MrLar fields (`flags`, `tags`, `nation`).
  If you find yourself checking `name.includes(...)` to classify a ship, you
  are doing it wrong.
- **Do not classify Bismarck Zwei as a META ship.** Her MrLar record has
  `flags=0` and `nation=4` (iron_blood); she is not structurally META.
- **Do not treat Hood as a retrofit ship** merely because the game has a
  Hood retrofit. MrLar's data may not include every in-game retrofit; the
  normalized `retrofit.hasRetrofit` reflects MrLar's structural state, and
  drift from in-game reality is a known coverage gap.
- **Canonical IDs are strings.** Never coerce them to JavaScript numbers.
- **Preserve provenance.** Every normalized record already carries
  per-field provenance. Later phases must maintain or extend this map, not
  strip it.
- **Never silently resolve source conflicts.** Conflict records land in
  `data/generated/master/reports/conflicts.json`. If a later phase decides
  to override a value, that decision must be represented as an explicit
  reconciliation record.
- **Subjective tier rankings do not belong in master game data.** Anything
  opinionated is a separate future layer.
- **Personal account data must remain separate from master data.** Master
  data never assumes account state.

## Licensing and public distribution

The project is published as open source under **GPL-3.0-only** (`LICENSE`).
Boundaries are documented in `docs/open-source-distribution.md`; per-source
license status is in `THIRD_PARTY_NOTICES.md`.

- **Inspect the license of every new dependency or upstream source.** Read its
  actual license file and package metadata locally. Never infer a license from
  reputation or from a sibling project. If nothing confirms it, record it as
  "license not found" or "ambiguous" — never guess, and never claim an
  unlicensed source may be redistributed.
- **Update `THIRD_PARTY_NOTICES.md` in the same change** that introduces,
  changes, or removes a dependency or upstream source.
- **New code must remain compatible with GPL-3.0-only.** `@lycoristech/azurapi`
  is a GPL runtime dependency, so a GPL-incompatible dependency cannot be
  added.
- **Never commit game assets.** No ship portraits, skins, chibis, skill icons,
  equipment icons, or audio. Any future asset cache or offline asset pack lives
  outside the source repository and is gitignored. Game assets are never GPL
  project assets.
- **Never commit personal account data**, screenshots, or exports.

## Source precedence

Documented in `docs/source-precedence.md`. Enforced in code in
`src/normalization/normalize.ts`.

## After any implementation change

Run:

```
npm run typecheck
npm run test
npm run data:sync
npm run data:validate
```

The last two must exit 0 unless the change explicitly regresses coverage.

## What is intentionally not here yet

- Stat scaling curves, retrofit-node graphs, fleet-tech comparisons.
- Skin catalogs beyond ID references, asset binaries.
- OCR, screenshot ingestion.
- Personal account state, ship / equipment ownership, level tracking.
- Recommendation logic, tier lists, fleet composition.
- Any UI or interactive interface.

Do not add any of the above until an explicit task authorizes it.
