# Equipment data inventory

> **Measurement and gap analysis only.** This document builds no fit model,
> scores no item, allocates nothing, and recommends no loadout. It answers four
> questions and nothing else: which equipment facts are normalized today, which
> exist in a local upstream source but are not normalized, which are absent from
> every local source, and which of the gaps would matter to a future Equipment
> Fit / Allocation Engine.
>
> Every count here is **probed from the real files** by `npm run equipment:audit`
> (`src/equipment-audit/audit.ts`), not declared, so the report cannot drift from
> the data it describes. Local files only — no network, and no `.local/` account
> data is read.

## Executive summary

- **928 equipment records** and **248 augments** are normalized. Every one is
  matched 1:1 to its MrLar upstream record.
- **The enhancement / stat-contribution model is already normalized and
  deterministic.** 894 of 928 items carry a stat block, and for every one of
  them `stats[].values.length === maxLevel + 1` (zero exceptions): one stat value
  per enhancement step from +0. Equipment stat lines are all **flat additive** —
  no percent stat appears on any item. **Auxiliary gear and stat contributions
  are scorable today.**
- **Compatibility is fully normalized.** Item `type`, `equippableMain` /
  `equippableSub` hull allow-lists, and the `hullRestriction` exclusion list are
  all present and already drive `src/account/compatibility.ts`.
- **Weapon performance is now NORMALIZED** (`equipment.weaponPerformance`, on
  **534 non-aircraft weapons**): `damage`, `reload`, `coefficient` as per-
  enhancement series (534/534 aligned to `maxLevel+1`), `armor_mod` labelled
  `{light,medium,heavy}`, `count`/`ammo`/`bulletType`/`range` scalars/pairs, and
  `barrage_id` kept as a **reference**. These are **source facts, not DPS** —
  nothing is combined into a damage-per-second number, barrages are not resolved,
  and `spread_angle`/`buffs` (prose) stay unnormalized.
- **Aircraft performance is now NORMALIZED** (`equipment.aircraftPerformance`, on
  **180 aircraft**): plane `hp`/`hpGrowth`/`reload` per-enhancement series,
  `speed`/`dodge`/`dodgeLimit`/`crashDamage`/`count` scalars, `interceptor`
  availability/count/reload, and the `armaments[]` payload (391 munitions:
  218 guns, 110 bombs, 47 torpedoes, 8 rockets, 8 unknown depth-charges). Each
  armament keeps its own `damage` series, `armorModifiers`, `count`, and a
  barrage **reference**; `kind` is derived only from the source `weapon_type`
  (+`bullet_type`), unmapped types stay `"unknown"` and warned. **Source facts,
  not airstrike DPS.** `weaponPerformance` and `aircraftPerformance` are mutually
  exclusive. **Equipment skills** are still not modeled.
- **The raw game weapon tables are not the source.** `weapon_property.json`,
  `aircraft_template.json`, `barrage_template.json`, and
  `spweapon_data_statistics.json` are all **2-byte empty stubs** in this checkout.
  MrLar's resolved `weapon` object and `barrages.json` (1137 records) are the
  only local weapon/barrage sources — and they are complete enough to work from.
- **Upgrade and acquisition data exist upstream, unnormalized.** MrLar
  `equip_upgrade_cost.json` (per-item enhancement cost), `gear_lab.json` (289
  craft/upgrade recipes), and `equip_drops.json` (prose locations + lab links).

Fact tally: **24 normalized · 20 upstream-only · 3 missing everywhere.**

## Sources inspected

| Source | State | Note |
|---|---|---|
| `data/generated/master/equipment.json` | 928 records | canonical record measured against |
| `data/generated/master/augments.json` | 248 records | parallel record type |
| MrLar `data/equipments.json` | 928 | **primary**; carries `weapon` + `armaments` |
| MrLar `data/augments.json` | 248 | augment source |
| MrLar `data/barrages.json` | 1137 | structured barrage parts (`weapon.barrage_id`) |
| MrLar `data/special_weapons.json` | 6 | standalone weapon objects |
| MrLar `data/default_equips.json` | 93 | starter gear (not player inventory) |
| MrLar `data/equip_upgrade_cost.json` | 927 | enhancement cost per step |
| MrLar `data/gear_lab.json` | 289 | gear-lab craft/upgrade recipes |
| MrLar `data/equip_drops.json` | 895 | acquisition (locations + lab links) |
| raw-EN `sharecfgdata/equip_data_statistics.json` | 10376 | populated; `weapon_id` refs a **stub** table; `damage` is a display string |
| raw-EN `sharecfgdata/equip_data_template.json` | 9188 | populated; tier chain + material cost |
| raw-EN `ShareCfg/weapon_property.json` | **EMPTY STUB** | raw weapon-firing table absent |
| raw-EN `ShareCfg/aircraft_template.json` | **EMPTY STUB** | raw plane table absent |
| raw-EN `ShareCfg/barrage_template.json` | **EMPTY STUB** | raw barrage table absent |
| raw-EN `ShareCfg/spweapon_data_statistics.json` | **EMPTY STUB** | raw special-weapon table absent |
| raw-EN `ShareCfg/equip_upgrade_data.json` | 282 | gear-lab recipes (second source) |
| Fernando `equipment.json` | 849 | prose `desc` + skill text + per-level stats; `damage` is a display string |
| Fernando `equipment_skill.json` | 152 | prose skill name + description |
| Lycoris `@lycoristech/azurapi` equipment | **ABSENT** | AzurAPI is ship-only (slot types only, no equipment catalog) |
| `data/generated/assets/equipment.json` | 848 | icon URL references only |

Upstream match rate against the 928 normalized items: MrLar 100%, upgrade-cost
99.9%, drops 96.4%, assets 91.4%, Fernando 90.8% (by prose `desc`).

## Normalized equipment facts we already have

Structured and safe to build on today:

- **Identity** — `id` (string, never coerced), `names.en`, `aliases` (sparse),
  `rarity`, `type` (the slot-match key), `faction`, `tech` (gear tier),
  `limitGroup`, `labels`, `obtainable`, `important`, `iconRef`, and full
  per-field `provenance`.
- **Compatibility** — `equippableMain` (822 items), `equippableSub` (681),
  `hullRestriction` (825), and `type` matched against
  `ship.equipmentSlots[].equipmentTypes`. This is a complete slot-fit model.
- **Enhancement / stats** — `maxLevel` (real cap; observed 3/6/7/10/11/13, never
  a fixed +10/+13) and `stats[].values` (one flat value per enhance step). Stat
  codes seen: `fp, avi, aa, hp, trp, hit, eva, asw, spd, rld, luck, oxygen`.
- **Skills** — `skillIds` (193 items; ids into `skills.json`). A **resolver**
  (`src/equipment/equipment-effects.ts`,
  `getEquipmentEffectSummary(equipment, skills, coverage?)`) turns these into
  structured summaries: resolved skill (name/type/prose description/parameters),
  any accepted inferred effects, and coverage-ledger status. Measured: all 184
  distinct equipment skill ids resolve, but **none carries an accepted effect**
  and **none is in the ship-derived coverage ledger** — so equipment skills are
  **prose-only** (real effect text, **not modelled**, never scored). "No accepted
  effect" is not "no effect".
- **Weapon performance** — `weaponPerformance` on **534 non-aircraft weapons**:
  `damage`/`reload`/`coefficient` per-enhancement series, `armorModifiers`
  `{light,medium,heavy}`, `count`/`ammo`/`bulletType`/`range`, `barrageIds`
  (references). **Source facts, not DPS.** Read at a level with
  `getEquipmentWeaponPerformanceAtLevel(equipment, level)` in
  `src/equipment/weapon-performance.ts` (null-safe, never NaN).
- **Aircraft performance** — `aircraftPerformance` on **180 aircraft**: plane
  `hp`/`hpGrowth`/`reload` series, `speed`/`dodge`/`dodgeLimit`/`crashDamage`/
  `count` scalars, `interceptor`, and the `armaments[]` payload (each with its
  own `damage` series, `armorModifiers`, `kind`, and barrage reference). **Source
  facts, not airstrike DPS.** Read at a level with
  `getEquipmentAircraftPerformanceAtLevel(equipment, level)` in
  `src/equipment/aircraft-performance.ts`.
- **Assets** — `iconRef` + the asset-catalog icon URL (references only).

`speciality` is normalized but **prose** (`Lock` / `Volley` / `Torpedo` / `N/A`)
— a hint, not a rule; do not score off it.

## Upstream facts not yet normalized

All present in a **local** source, dropped or never mapped during normalization:

**Weapon performance PROSE / secondary fields.** The core weapon facts are now
normalized (above). What is **still** unnormalized from MrLar `weapon`: the prose
`spread_angle`, the `buffs[]` on-hit effect strings, and secondary numerics
(`velocity`, `spread`, `angle`, `shell_range`, `bullet_id`, `pierce`, `delay`).
Barrages are kept only as references — `barrages.json` (1137) is not resolved.

**Aircraft PROSE / rare fields.** The core aircraft facts are now normalized
(above). What is **still** unnormalized: the rare interceptor `int_*` fields
(`int_dodge` on 3, `int_speed` on 2, `int_hp_growth`/`int_dodge_limit` on 1), and
each armament's prose `spread_angle` / secondary numerics. Barrages stay
references.

**Skill meaning / effects.** Equipment `skillIds` are normalized and now *resolved*
by a helper (above), but the effect MEANING is prose-only: `skills.json` carries
structured magnitudes for *ship* skills yet equipment skills carry **no accepted
inferred effect** and are absent from the coverage ledger; Fernando `skill` /
`equipment_skill` add prose text. Deferred-known and unclassified effects are not
scored. MrLar `skill_levels` (per-skill level progression) exists on only a couple
of items. **Augment** `skillUpgrades` are a separate model (out of scope for the
equipment resolver).

**Upgrade / acquisition.** `equip_upgrade_cost.json` (coins + items per step, 927
items), `gear_lab.json` + `equip_drops.lab_from/lab_to` (craft/upgrade paths, 330
items), and `equip_drops.locations[]` (prose drop locations, 746 items).

**Metadata.** `servers` (EN/JP/CN availability) is on the MrLar record but dropped
for equipment (ships keep it). Fernando / raw-EN `descrip` carry a prose
description MrLar lacks.

## Missing facts (absent from every local source)

- **Unique / exclusive-to-ship restriction** — some gear is bound to one ship
  in-game; no local source states that beyond hull/type. `limitGroup` is the
  closest structured signal.
- **Raw game `weapon_property` table** — a 2-byte stub. *Not blocking:* MrLar's
  `weapon` object already carries the resolved firing values.
- **Research / blueprint source for equipment** — no local table states which
  gear comes from research/PR.

## Sample equipment dossiers

Picked **by rule** from the live corpus (the type filter plus the lowest
canonical id), so they are reproducible — a corpus change shows up as a different
item, never a stale hand-picked name.

| Role | Item (id) | Normalized | Upstream-only | Missing |
|---|---|---|---|---|
| DD gun | 76mm AA Gun (11000) | 18 | 13 | 3 |
| CL gun | Twin 152mm Main Gun (12000) | 18 | 13 | 3 |
| BB gun | Triple 305mm MK8 Main Gun (14000) | 18 | 12 | 3 |
| torpedo | 533mm Triple Torpedo Mount Mk 17 (15200) | 20 | 13 | 3 |
| AA gun | Single 20mm Oerlikon AA Gun Mount (16000) | 18 | 13 | 3 |
| fighter | F2A Buffalo (17000) | 18 | *(aircraft perf.)* | 3 |
| torpedo / dive bomber | *(lowest-id bomber)* | 18 | *(armaments payload)* | 3 |
| auxiliary | *(lowest-id aux)* | ~15 | few | 3 |
| submarine torpedo | Mark 14 Submarine Torpedo (15000) | 21 | 13 | 3 |
| augment | Huggy Pillow of Bravery (10000) | stats `fp,hit`; 1 skill upgrade; craftable |

For **every weapon dossier** the upstream-only list is the same shape: `weapon
damage / reload / coefficient / armor_mod / count / range / ammo / barrage`, plus
enhancement upgrade cost and (usually) drop locations — i.e. everything a fit
engine needs to rank a gun is present locally and unnormalized. The **auxiliary**
role is the exception: it is pure stat gear, and its `stats[].values` are already
normalized, so it is largely scorable today. The **augment** record reuses the
equipment stat model plus a skill-**upgrade** model (`skillUpgrades: replace X
with Y`), has no weapon object, and matches hulls by `AugmentType`.

Run `npm run equipment:audit` for the full per-dossier fact lists.

## Personal inventory model (for context; no account data read)

Inventory is a list of **physical copies**, not a quantity on a master record:
three Twin 410mm guns at +10/+6/+0 are three separate `EquipmentCopy` records,
each with a stable `copyId` and its own `enhancement` (from +0, capped at master
`maxLevel`). An `EquipmentAssignment` is `(copyId, shipId, slotId)`; names, stats
and icons resolve from master data at display time and are never stored. Two
invariants (`src/account/service.ts` + `compatibility.ts`): a `copyId` is
assigned at most once, and a `(shipId, slotId)` holds at most one copy.
Compatibility already enforces slot type + hull allow-lists + hull exclusion. The
allocation engine will layer *ranking* on top of this existing *legality* check.

## Optimizer / allocation relevance ranking

**High** — needed to say "this item is good on this ship":
stat values by enhancement *(normalized)*, weapon `damage` / `reload` /
`coefficient` / `armorModifiers` / `count` *(normalized — `weaponPerformance`)*,
plane `hp` and `armaments` payload *(normalized — `aircraftPerformance`)*. All
source facts, not DPS.

**Medium** — useful refinements:
weapon/armament `range` / `ammo` / `bulletType` / `barrageIds` *(normalized as
facts / references)*; plane `speed`/`dodge`/`crashDamage`, interceptor
*(normalized)*; `velocity` / `spread` / `spread_angle` *(still upstream prose)*;
equipment skill meaning, enhancement cost, gear-lab path, drop locations,
`servers`, unique-to-ship restriction *(missing)*.

**Low** — display-only or low-trust:
`speciality` label, prose descriptions, `buffs` text, rare interceptor `int_*`
fields, `skill_levels`, raw `weapon_property` stub, research source *(missing)*.

## Recommended next implementation slices (not implemented here)

1. ~~**Normalize the equipment stat-contribution model.**~~ **Done** —
   `src/equipment/equipment-stats.ts`.
2. ~~**Normalize the MrLar `weapon` performance object.**~~ **Done** —
   `weaponPerformance` on 534 non-aircraft weapons (`damage`/`reload`/
   `coefficient` per-enhancement series, `armorModifiers` `{light,medium,heavy}`,
   `count`/`ammo`/`bulletType`/`range`, `barrageIds` as references). Source facts,
   **not DPS**. The `armaments` payload was intentionally left to aircraft
   normalization (see below), and `barrage_id` is a **reference** — barrages are
   not resolved.
3. ~~**Normalize aircraft payload/performance.**~~ **Done** —
   `aircraftPerformance` on 180 aircraft (plane stats + `armaments[]` with
   source-derived `kind`). Source facts, **not airstrike DPS**.
4. **Equipment Fit Engine v1 that consumes weapon + aircraft facts.** The Fit
   Engine is still **stat-fit only**; it does not read `weaponPerformance` or
   `aircraftPerformance` yet. A v1 would use
   `getEquipmentWeaponPerformanceAtLevel()` /
   `getEquipmentAircraftPerformanceAtLevel()` to reason about damage / reload /
   armor-modifier / payload fit — without inventing a DPS or airstrike formula.
5. **Normalize equipment skills / special effects**, or run a **stage enemy data
   audit** (armor types / compositions) so armor modifiers can be matched to
   content.

**Deliberately not next:** reverse-engineering DPS / airstrike formulas. The
inputs now exist (`weaponPerformance`, `aircraftPerformance`), but the exact
damage expressions (slot efficiency, ship stat scaling, uptime, air power) are
game rules that must be **sourced**, not curve-fitted — a plausible-but-wrong
formula yields confident, precise, wrong numbers.

## Equipment Stat Contribution Model v0

Implemented in `src/equipment/equipment-stats.ts` — the first slice above, and
the only equipment domain logic that exists so far.

**What it does.** Given a normalized equipment record and an enhancement level,
it returns the structured stat contribution the item provides at that level:

```
getEquipmentStatContributions(equipment, enhancementLevel)
  -> { ok: true, equipmentId, enhancementLevel, maxLevel, contributions, warnings }
   | { ok: false, error }
getEquipmentStatValue(equipment, statCode, enhancementLevel)  -> number | null
validateEnhancementLevel(equipment, enhancementLevel)         -> { ok, ... }
```

Each contribution is `{ equipmentId, stat, known, value, enhancementLevel,
source }` — enough for a future fit explanation to say "this item gives +45 AVI
at +10" without any UI text living here.

**Enhancement-level indexing.** The value is a direct lookup:
`stats[].values[enhancementLevel]`. This is exact because the audit verified
`values.length === maxLevel + 1` for every stat-bearing item (zero exceptions).
The level must be an integer in `[0, maxLevel]`; out-of-range and non-integer
levels are **rejected** (`{ ok: false }`), never silently clamped. The recognized
stat codes are measured, not assumed: `hp, fp, trp, avi, aa, rld, hit, eva, asw,
spd, luck, oxygen`. An unrecognized code is preserved with a warning and
`known: false` — never remapped.

**Missing / sparse / zero.** A stat the item does not grant is `null`, never `0`.
A source-stated `0` (e.g. Rammer's `fp` at +0) is kept as `0`. Nothing can return
`NaN`: a non-finite value is dropped with a warning.

**What it does NOT do (deliberate boundaries).**

- It does **not** model weapon DPS (damage / reload / coefficient / armor_mod are
  still only in the unnormalized MrLar `weapon` object).
- It does **not** model aircraft performance or plane payloads.
- It does **not** model equipment skills or special effects.
- It does **not** read account inventory and it **allocates nothing** — account
  copy enhancement is passed in later by the fit/allocation engine; this module
  never reads it.

## Limitations

- Counts reflect the current pinned upstream clones under `external/` and the
  installed Lycoris package; they move when `npm run data:sync` reruns against new
  upstream commits.
- `weapon.damage` alignment to `maxLevel+1` is verified for the 534 arrays that
  carry damage; some `weapon` objects (e.g. aircraft bodies) carry `reload`/`hp`
  instead of `damage`, so field-presence counts differ by field.
- This audit measures **presence and structure**, not correctness of upstream
  values. It does not attempt any damage math, and it treats `spread_angle`,
  `buffs`, `descrip`, and `speciality` as prose that must not be scored.
