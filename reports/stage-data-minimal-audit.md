# Minimal stage / enemy data audit — 12-4, 13-1..13-4

Measurement only. Local files (`external/azur-lane-tools-data/EN/ShareCfg/`)
only. No network, no `.local/`. Goal: is there usable stage/enemy data for
these five stages? Short answer: **no — metadata-only.**

## 1. Sources inspected

| file | bytes | status |
|---|---|---|
| `chapter_setting.json` | 145,815 | POPULATED — per-stage flags only |
| `chapter_template.json` | 2 | **EMPTY STUB** (grid/cells/waves) |
| `expedition_data_template.json` | 2 | **EMPTY STUB** (per-stage detail) |
| `expedition_data_by_map.json` | 585,975 | POPULATED — named story maps, not 12/13 grid |
| `expedition_data_by_chapter.json` | 7,807 | 9 records (chapters 1–9-ish), no 12/13 |
| `enemy_data_statistics.json` | 12,926,593 | POPULATED — enemy stat catalog (no stage link) |
| `enemy_data_by_type.json` | 1,709 | type labels only |
| `enemy_data_skill.json` | 825 | tiny |

The tables that would carry per-stage enemy layout/waves
(`chapter_template`, `expedition_data_template`) are **2-byte stubs** in this
sparse checkout.

## 2. 12-4

Present as **metadata-only**. `chapter_setting["1204"]` = `{expedite, hide, id}`.
No enemy list, no waves, no boss, no composition.

## 3. 13-1 .. 13-4

All **metadata-only**, identical shape:
`chapter_setting["1301".."1304"]` = `{expedite, hide, id}`. No enemy/wave/boss data.

## 4. Enemy composition availability

**Missing per stage.** No local file links a stage id (1204 / 130x) to enemy
ids or fleets. `enemy_data_statistics.json` (13,577 records) is a standalone
enemy catalog keyed by enemy id: `armor(+growth)`, `air`, `antiaircraft`,
`cannon`, `torpedo`, `battle_unit_type`, `equipment_list`, `rarity` — but with
**no stage reference and no enemy level** (level would come from stubbed
per-stage tables). So enemy *stats* exist; enemy *composition for these stages*
does not.

## 5. Wave / spawn availability

**Missing.** Wave/spawn/grid data lives in `chapter_template` /
`expedition_data_template`, both empty stubs. No wave, spawn, cell or boss-node
data for any target stage.

## 6. Aircraft / AA-pressure availability

**Missing per stage.** No air-wave, plane-spawn, or air-pressure signal is tied
to 12-4 / 13-x. Enemy `air` / `antiaircraft` stats exist in the enemy catalog
but cannot be attributed to a stage without the missing composition tables.

## 7. Stage-aware weaponPerformance armor modifiers?

**No.** Two blockers: (a) no stage→enemy composition link, and (b) enemy `armor`
is a raw magnitude (sample values 0/5/6/21/42), not a light/medium/heavy class,
so it does not map to `weaponPerformance.armorModifiers.{light,medium,heavy}`.
Stage-aware armor targeting is not derivable from local data today.

## Stage coverage

| stage | classification |
|---|---|
| 12-4 | metadata-only |
| 13-1 | metadata-only |
| 13-2 | metadata-only |
| 13-3 | metadata-only |
| 13-4 | metadata-only |

## 8. Recommendation

**C — proceed without stage data** (primary). The main-chapter composition/wave
tables are stubs and enemy armor-class is not present, so a local stage profile
(**A**) is not feasible from this checkout. If stage-aware fit becomes required,
fall back to **B** — a small manually-curated fixture (per-stage armor-class mix
+ air-pressure flag) — rather than attempting to reconstruct it from the enemy
catalog, which lacks the stage linkage.
