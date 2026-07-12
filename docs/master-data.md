# Master data (v1)

The `data:sync` command produces normalized master data under
`data/generated/master/`. The directory is gitignored — the source of truth
is the code in `src/normalization/` plus the pinned upstream commits recorded
in `data/manifests/upstream-sources.json`. Anyone can reproduce the output
byte-for-byte by running `npm run data:bootstrap && npm run data:sync`.

## Files produced

```
data/generated/master/
├── ships.json                # canonical ship records
├── equipment.json            # canonical equipment records
├── skills.json               # canonical skill records (union of MrLar + raw EN + Fernando)
├── augments.json             # canonical augment records
├── indexes/
│   ├── ship-by-name.json         # normalized EN name -> [canonical id]
│   ├── ship-by-alias.json        # normalized alias  -> [canonical id]
│   ├── ship-by-source-id.json    # source -> {source id -> canonical id}
│   ├── equipment-by-name.json    # same shape as ship-by-name
│   └── equipment-by-source-id.json
├── reports/
│   ├── conflicts.json            # per-field disagreements between sources
│   ├── unmatched-records.json    # source records that could not be joined
│   ├── invalid-references.json   # broken canonical references (see below)
│   ├── coverage.json             # per-source join coverage + classification counts
│   ├── id-mapping.json           # canonical id -> full sourceIds for every entity
│   └── skill-effect-coverage.json # EVERY stat-buff candidate clause, accepted or not
└── manifest.json                 # schema version, source pins, counts, sha256 hashes
```

## Canonical IDs

Canonical entity IDs are **stable strings**. They are never coerced to
JavaScript numbers.

| Entity | Canonical ID = |
|---|---|
| Ship | MrLar `gid` as a string (also matches Lycoris string IDs) |
| Equipment | MrLar `id` as a string |
| Skill | MrLar `id` as a string (or the raw EN / Fernando id when back-filled) |
| Augment | MrLar `id` as a string |

Every entity carries a `sourceIds` block that preserves every matched
upstream identifier separately:

```ts
interface SourceIdentifiers {
  mrlar?: string;              // MrLar local id (numeric string)
  azurLaneTools?: string[];    // raw EN LB variant ids
  fernando?: string;
  lycoris?: string;
}
```

For Belfast (canonical `20212`) the sourceIds look like:

```json
{ "mrlar": "115",
  "azurLaneTools": ["202121", "202122", "202123", "202124"],
  "fernando": "115",
  "lycoris": "20212" }
```

## ID-space distinctions preserved

- MrLar's `id` (local numeric key) is distinct from MrLar's `gid` (global game ID).
  Belfast's local id is `115`, her gid is `20212`.
- AzurLaneTools raw EN uses 6-digit **LB variant IDs** (e.g. `202121…4`), not
  the 5-digit gid. The normalizer records **the array of variant IDs** per
  ship, sourced from Fernando's `sid` field where available.
- Fernando's `id` matches MrLar's `id`; Fernando's `gid` matches MrLar's `gid`.
- Skill / equipment / augment IDs are shared across MrLar / Fernando / raw EN.

## Classification is structural, not name-based

Ship variant type is derived from **MrLar's `flags` bitmap and `tags` array**
and from the numeric `nation` code. It is **never** inferred from a name
substring. This is why "Bismarck Zwei" is NOT classified as META and "μ
armor" ship samples are not called "META Showdown" samples anywhere.

The bitmap semantics come directly from MrLar's own type declaration in
`external/mrlar-azur-lane-data/types/ships.d.ts`:

| Bit | Flag | Meaning |
|---|---|---|
| 1 << 0 | BULIN | Bulin (universal training ship) |
| 1 << 1 | RETRO | Ship has a retrofit sub-record (`retro` field) |
| 1 << 2 | RESEARCH | Priority Research ship |
| 1 << 3 | FATE | Ship has Fate Simulation extension |
| 1 << 4 | META | META Showdown ship |

Additional structural flags:

- `isCollab` — `nation` code in the range 101–115 (Neptunia, KizunaAI, Hololive, …).
- `isMuSeries` — the string tag `"μ"` is present on the ship's `tags` array.
- `isLittleForm` — a `little-*` tag (`little-series`, `little-beavers`, `little-musashi`).
- `isBase` — none of the above.

All flags are independent booleans on `classification`. **They are not
collapsed into a single generic `variant` flag**, because the task-level
concepts (base / retrofit / alternate form / μ-series / child form / META /
research / collab) are all first-class.

## Retrofit relationship

MrLar represents retrofit as a **sub-record on the base ship** (`ships[key].retro`),
not as a separate ship entity. The normalized `retrofit` field is:

```ts
{ hasRetrofit: boolean;
  retrofitId?: number;
  minLevel?: number;
  minLimitBreak?: number; }
```

If MrLar has no retrofit information for a ship the field is
`{ hasRetrofit: false }`. Absence of a MrLar retrofit sub-record does not
prove the game lacks a retrofit — it only means MrLar hasn't recorded one.
Any dependent normalization phase must treat this as a known coverage gap.

## Provenance

Every normalized record carries a `provenance` map: normalized field path →
list of `FieldProvenance` entries.

```ts
interface FieldProvenance {
  source: SourceName;
  sourcePath: string;   // e.g. "data/ships.json"
  sourceId?: string;    // source-scoped identifier
  sourceCommit?: string;
  transformation?: string;
}
```

For Belfast's `names.en` field, provenance is a 4-entry list — MrLar,
AzurLaneTools raw EN, Fernando, Lycoris — indicating every source that
independently confirmed the English name. `names.en` has been agreed by
all four sources for Belfast.

Provenance never contains subjective reasoning. Precedence decisions live
in code (`src/normalization/`) and are documented in
[`source-precedence.md`](./source-precedence.md).

## Conflicts

Conflicts (see `reports/conflicts.json`) are never silently resolved. Each
conflict has a `kind`:

- `value-mismatch` — same canonical id, different value in two sources.
- `missing-in-primary` — non-primary source has a field the primary lacks.
- `ambiguous-name-match` — a normalized name resolves to two canonical ids.
- `unmatched-source-record` — a source record could not be joined.
- `invalid-reference` — a canonical field references a canonical id not in
  the target set.
- `duplicate-canonical-id` — two records collided on the canonical id.
- `unsupported-variant-relation` — a variant relation we cannot yet model.

Each conflict record includes both source values so the disagreement can be
inspected without loading the upstream repositories.

## Extraction coverage ledger

`reports/skill-effect-coverage.json` applies the same principle as conflicts —
**nothing is silently resolved, and nothing is silently dropped** — to inferred
skill effects.

`Skill.inferredEffects` is read out of English prose, and the extractor rejects
rather than guesses. That policy has a trap: once the effect list is the only
artifact, **a rejection is indistinguishable from an absence**. A clause the
extractor silently failed to match and one it consciously declined to model look
identical, and a coverage gap becomes an invisible coverage gap.

So every stat-buff candidate clause in the corpus is written down, in exactly one
disposition:

- `accepted` — an inferred effect was emitted (`self`, `fleet-all`, `fleet-hull`).
- `deferred-known` — a **recognized** target/effect family we do not emit yet.
  Records evidence, skill id, family, target family, rejection reason, every
  blocker, and a **recommended future extractor**.
- `unclassified` — could not be reliably categorized. Kept, never swept into a
  plausible family.

`accepted + deferred-known + unclassified == candidate clauses`, and the audit
(`npm run skills:audit`) re-scans the descriptions independently to prove that no
candidate phrase disappeared. See `docs/skill-data-audit.md`.

## Reference validation

The invalid-references report covers:

- ship → skill (via `skillIds`)
- ship → augment (via `uniqueAugmentId`)
- equipment → skill (via `skillIds`)
- augment → skill (via `skillUpgrades[]`)

Slot **defaultEquipmentId** is NOT validated against the canonical set
because default equipment IDs point into a separate raw-EN "generic
default" ID space (typically IDs 100–499) that is not a player-facing
entity — the user's account does not own these individually.

## Reproducing the data

```
npm run data:bootstrap        # refresh external/ clones + upstream-sources.json
npm run data:sync             # regenerate data/generated/master/
npm run data:validate         # schema + hash + integrity checks
```

Runs are byte-deterministic given identical upstream commits:
`manifest.json` records a sha256 for every generated file; running
`data:sync` twice back-to-back produces the same hashes. There is no
timestamp field embedded in content whose determinism is tested.

## What v1 explicitly does not include

- Base + level stat scaling curves.
- Retrofit-node graphs or retrofit-cost normalization.
- Fleet Technology cross-ship comparisons.
- Ship voice lines, skins beyond ID references, or asset binaries.
- Any subjective information (tier lists, meta rankings, PvP/PvE weights).
- Personal account data.
