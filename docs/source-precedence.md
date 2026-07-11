# Source precedence

This document describes which upstream source acts as the primary source of
truth for each normalized field family in the master data. The policy is
implemented in `src/normalization/normalize.ts`; if the code and this
document ever disagree, the code is authoritative and this document is out of
date.

## Sources at a glance

| Source | Role |
|---|---|
| `mrlar-azur-lane-data` | Primary normalized source for ships, equipment, skills, augments, aliases, retrofit costs, fleet tech tables. |
| `azur-lane-tools-data` (EN) | Raw EN verification source — canonical game IDs, ship / equipment / skill templates, retrofit / breakout / transform structures. |
| `fernando-azur-lane` (5.0.0) | Secondary normalized fallback and cross-source verifier. |
| `lycoris-package` (`@lycoristech/azurapi`) | Localized names, thumbnail URLs, additional ship representation. Not the ship-existence oracle — Lycoris coverage is incomplete. |

Fernando is treated as **optional**. A missing Fernando clone must not cause
sync to fail; instead the ship / equipment records simply omit the `fernando`
source id and any Fernando-only provenance entries.

## Precedence policy per field family

Format: **field → primary → secondary contributors** (what the secondary
contributes without overwriting the primary).

### Ships

- **canonical id** → MrLar `gid` as string. Non-negotiable.
- **`sourceIds.mrlar`** → MrLar `id` (numeric string, local key).
- **`sourceIds.azurLaneTools`** → raw EN LB variant ids from Fernando's `sid`
  (verified against `EN/sharecfgdata/ship_data_template.json`). If Fernando
  is unavailable, `${gid}${lb}` is tried for lb 1..4.
- **`sourceIds.fernando`** → Fernando `id` where Fernando `gid` equals MrLar
  `gid`; falls back to `id` when the gid match fails and the id equals MrLar
  `id`.
- **`sourceIds.lycoris`** → canonical id if Lycoris carries a record for it.
- **names.en** → MrLar `name`. Confirmed by raw EN `english_name`, Fernando
  `name`, Lycoris `names.en` when they agree. Disagreement produces a
  `value-mismatch` conflict.
- **names.jp / cn / code / global** → MrLar (`global_name`) plus Lycoris
  (`names.jp/cn/code`). No overwriting between them; each source that has
  the field contributes a provenance entry.
- **hullType, faction, rarity** → MrLar (with catalog resolution against the
  MrLar-published Hull / Nation / Rarity enums). Fernando's `type`,
  `nationality`, `rarity` are checked; disagreement is recorded as
  `value-mismatch`.
- **classification** → MrLar `flags` bitmap + `tags` + `nation`. Structural
  only. **Never inferred from name**.
- **skillIds** → MrLar final-tier `skills` array.
- **equipmentSlots** → MrLar final-tier `slots` array.
- **baseStats** → MrLar first-tier `stats` block.
- **retrofit** → MrLar `retro` sub-record.
- **fleetTech** → MrLar `fleet_tech`.
- **uniqueAugmentId** → MrLar `unique_aug`.
- **skinIds, servers, iconRef** → MrLar.
- **aliases** → union of `meta/ship_aliases.json` + the ship record's
  `aliases`, sorted, deduplicated.

### Equipment

- **canonical id** → MrLar `id` as string.
- **`sourceIds.fernando`** → Fernando key (same ID namespace as MrLar).
- **`sourceIds.azurLaneTools`** → matching key in
  `EN/sharecfgdata/equip_data_template.json`.
- **type, rarity, faction** → MrLar catalog. Fernando cross-checked;
  disagreement is a `value-mismatch` conflict (e.g. equipment `39320`
  currently reports MrLar seaplane vs Fernando dive_bomber).
- **stats, skillIds, weapon presence, aircraft presence** → MrLar.
- **labels, speciality, tech, limitGroup, obtainable, important** → MrLar.
- **aliases** → union of MrLar `meta/equip_aliases.json` + record aliases,
  sorted, deduplicated.

### Skills

Skills have three-source coverage, and the union is built explicitly:

1. **Primary pass** — every MrLar skill becomes a canonical skill.
2. **Backfill pass 1** — every raw EN skill (`EN/ShareCfg/skill_data_template.json`)
   that MrLar doesn't have is added as a canonical skill sourced from raw EN,
   with a warning `backfilled from raw EN — not present in MrLar`.
3. **Backfill pass 2** — every Fernando skill still uncovered is added with a
   warning `backfilled from Fernando — not present in MrLar or raw EN`.

This backfill exists because MrLar's skill set (~2781) is smaller than raw
EN's (~3018) and ship / equipment records reference the wider space. Without
backfill, thousands of otherwise-valid references would be flagged as
broken.

### Augments

- Sourced only from MrLar. Raw EN's `spweapon_data_statistics.json` was
  intentionally not fetched (no v1 need beyond MrLar's `augments.json` +
  `augment_cost.json`, and augment hull compatibility is already encoded in
  MrLar's `AugmentType`).
- Fernando does not ship augments as a distinct entity space (they blend into
  equipment).

## Conflict handling

The policies above name a primary source, but a conflicting non-primary
value is **never dropped silently**. Every disagreement lands in
`data/generated/master/reports/conflicts.json` with both values under
`sources`, categorized by `kind` (`value-mismatch`, `missing-in-primary`,
etc.). Downstream code that needs to trust a specific field should either
accept the primary or read the conflict record and make a documented
override.

## Known coverage gaps

- **MrLar retrofit coverage may be incomplete.** Some in-game retrofits are
  not represented in MrLar's `retro` sub-record. `retrofit.hasRetrofit` on a
  normalized ship reflects MrLar's data as-is, not necessarily the current
  game state.
- **Lycoris coverage is incomplete.** Alsace META is not present. Bismarck
  Zwei is present but only because Lycoris ships base-ship data for her
  (Lycoris does not identify her as META Showdown).
- **AzurLaneTools raw EN is EN-only.** CN / JP / KR / TW server data is not
  fetched.
- **AzurLaneTools ship & equipment templates** live in `EN/sharecfgdata/`,
  not `EN/ShareCfg/`. The `EN/ShareCfg/ship_data_template.json` and
  `ship_data_statistics.json` files are 2-byte empty stubs.
- **Slot default equipment IDs** point into a separate raw-EN generic
  default ID space. They are not validated against the canonical equipment
  set.
