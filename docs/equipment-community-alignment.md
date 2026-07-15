# Equipment Fit Engine — community alignment audit

> **Measurement only.** This audit tests whether Equipment Fit Engine v0 reaches
> the same conclusions as the Azur Lane community for the equipment already used
> in the repository's tests/fixtures. It does **not** change the fit engine, add
> scoring, or normalize anything. Local fit numbers are produced deterministically
> by `npm run equipment:fit-audit` (`src/equipment-fit/alignment-audit.ts`);
> community reasoning is summarized by hand below.

> **Update — the data gaps this audit found are now closed.** Weapon combat
> facts are normalized as `equipment.weaponPerformance` for **534 non-aircraft
> weapons** (`damage`/`reload`/`coefficient` series, `armorModifiers`, `count`/
> `ammo`/`bulletType`/`range`, `barrageIds` references), and **aircraft** facts as
> `equipment.aircraftPerformance` for **180 aircraft** (plane stats + the
> `armaments[]` payload with source-derived `kind`). These are **source facts,
> not DPS / airstrike math**. **The Fit Engine v0 below is unchanged and still
> does not read either block**, so every `not-evaluable` / stat-sliver verdict in
> this report still describes the *current* engine. Consuming these facts is the
> job of a future Fit Engine v1; this audit's numbers are deliberately not
> re-scored. **Equipment skills** are normalized (`skillIds`) and now **resolved**
> by a summary helper (`getEquipmentEffectSummary`), which surfaces the skill,
> its prose description, parameters, and any accepted effects — but every
> equipment skill is **prose-only** (no accepted effect, not in the coverage
> ledger), so gear effects like Air Radar's AA aura are **surfaced, not scored**.

## Executive summary

- The engine's **compatibility gate is a genuine strength**: it independently
  recovers real community placement facts — CL/DD guns as BB *secondaries*, a
  sub-only DP gun *rejected* as a DD main gun, missiles restricted off plain DDs,
  AR-only auxiliaries — without being told.
- Its **stat-fit is correct only when the item's value is genuinely its stat
  lines** (e.g. the 6CRH AP Shell scores high, for the right reason).
- It is **blind to weapon combat performance.** Three fixture guns
  (Twin 152mm CL, Triple 203mm CA, Single 20mm AA) carry **no normalized stat
  lines at all** → `fitScore 0`, even though two are usable early weapons. Guns
  that *do* carry an incidental stat (Twin 410mm `fp5`, Triple 305mm `fp12`) are
  scored on that sliver, not on damage/reload/armor modifiers.
- It **cannot see the traits that make content-specific gear good**: the Type 3
  shell's anti-light/AA armor modifier, Air Radar's AA *skill*, a fighter's air
  control/payload. It correctly *warns* that these are unmodeled, so it never
  silently overclaims — but it cannot rank them.
- One clear **misalignment** is cheap to fix: the Rammer's defining stat
  (reload) is discarded as *unmatched* because the demand profile does not list
  `rld` for CL/CA hulls.

**Verdict:** the current system can model **stat-fit and legality**. It cannot
model **weapon combat performance**, **aircraft payload**, or **gear skills**, so
it cannot explain fast-proc guns, armor-modifier shells, AA-content gear, or
carrier planes.

## Method and sources

- **Fixtures** were extracted directly from `tests/equipment`,
  `tests/equipment-fit`, and `tests/account` (see the table below), then read
  from generated master data by canonical id.
- **Fit results** were produced by running the unchanged `analyzeEquipmentFit`
  over fixed ship+slot scenarios (real ships: Belfast CL, Warspite BB, Bremerton
  CA, Ayanami DD, Enterprise CV) at each item's max enhancement.
- **Community reasoning** is summarized from general community gear-guide
  consensus — Suchiguma / REGAL "Quick Gear Guide", the Guroteske PVE Equipment
  Guide, ECGC, and Azur Lane Wiki equipment pages. **No live web fetch was
  performed** (this task runs offline / no network); confidence reflects how
  settled each item's community judgment is, not a citation timestamp.

## Fixture equipment (extracted from tests)

| id | name | type | rarity | max | weapon/air | skills | normalized stats | used by |
|----|------|------|--------|-----|-----------|--------|------------------|---------|
| 1000 | Ship Maintenance Facility | auxiliary | rare | +6 | – | [10] | hp[90..171] | account/loadout, equipment/equipment-stats |
| 1060 | 6CRH AP Shell | auxiliary | super_rare | +13 | – | [6960] | fp[12..57] hit[11..23] | equipment/equipment-stats |
| 1100 | Air Radar | auxiliary | common_t2 | +3 | – | [9709] | aa[10..14] | account/loadout |
| 1600 | Rammer | auxiliary | common_t1 | +3 | – | – | rld[2..3] fp[0..2] | equipment/equipment-stats |
| 11280 | Twin 127mm Mk 16 DP Gun | dd_gun | super_rare | +13 | weapon | – | fp[35] aa[10] | account/loadout |
| 12000 | Twin 152mm Main Gun | cl_gun | common_t1 | +3 | weapon | – | **(none)** | account/loadout, account/fleets |
| 13000 | Triple 203mm (Improved) | ca_gun | common_t1 | +3 | weapon | – | **(none)** | account/loadout |
| 14000 | Triple 305mm MK8 | bb_gun | rare | +6 | weapon | – | fp[12] | account/loadout, equipment-fit/fit |
| 15200 | 533mm Triple Torpedo Mk 17 | torpedo | rare | +7 | weapon | – | trp[12] | account/loadout |
| 16000 | Single 20mm Oerlikon | aa_gun | common_t1 | +3 | weapon | – | **(none)** | account/loadout |
| 17020 | F2A Buffalo | fighter | common_t2 | +3 | weapon+air | – | avi[5] | equipment-fit/fit |
| 34100 | Twin 410mm | bb_gun | common_t2 | +3 | weapon | – | fp[5] | account/equipment |
| 34160 | Twin 410mm (Type 3 Shell) | bb_gun | super_rare | +13 | weapon | – | fp[25] aa[25] | account/equipment |
| 96000 | SY-1 Missile | missile | super_rare | +13 | weapon | – | trp[45] | account/loadout |

## Per-item: community view vs current engine

Fit numbers are `fitScore`/confidence from the deterministic audit run.

| item | community summary (reasoning category) | engine result | alignment |
|------|----------------------------------------|---------------|-----------|
| **12000** Twin 152mm CL | Early transitional CL gun; value is HE damage/reload; quickly replaced (early-game transitional; raw weapon damage) | CL main **0**/unknown; BB-secondary placement=**sub** **0**/unknown; warns weapon-not-modeled | **not-evaluable** (value); legality/placement correct |
| **13000** Triple 203mm CA | Solid early CA gun; value is damage/reload (early-game; raw weapon damage) | CA main **0**/unknown; no stat lines | **not-evaluable** |
| **16000** Single 20mm Oerlikon | The worst AA gun; not recommended (not recommended/niche; AA pressure) | **0**/unknown | **partially-aligned** — right verdict ("low"), wrong basis (blind, not "weak AA") |
| **34100** Twin 410mm | Early transitional BB gun (early-game; raw weapon damage) | BB main **6.4**/medium on `fp5` | **not-evaluable** — scored on a stat sliver |
| **14000** Triple 305mm MK8 | Early transitional BB gun (early-game; raw weapon damage) | BB main **14**/medium on `fp12` | **not-evaluable** |
| **15200** 533mm Torpedo Mk 17 | Early transitional torpedo; value is torp damage/reload/spread (early-game; shell pattern) | **3**/medium on `trp12` | **not-evaluable** |
| **34160** Twin 410mm **Type 3 Shell** | Content-specific: bonus vs **light armor** + ignite, strong vs aircraft/Siren mobs; not BiS vs heavy (armor modifier; content-specific) | BB main **46.8**/medium on `fp25 aa25` | **partially-aligned** — "notable" but for the wrong reason (no armor-modifier/content awareness) |
| **11280** Twin 127mm Mk 16 DP | Strong dual-purpose **secondary/AA** gun; high fire rate + AA (reload/fire-rate; AA pressure; DP) | BB-secondary placement=**sub** **49**/medium on `fp35 aa10`; DD-main **rejected** | **aligned** — strong verdict + correct legality (fire-rate still unseen) |
| **1060** 6CRH AP Shell | BB main-gun **AP damage** booster; strong on BB/BC (raw damage; armor modifier; aux stat) | BB aux **74.4**/medium on `fp57 hit23`; warns skills-not-modeled | **aligned** — high for the right reason (skill bonus still unseen) |
| **1100** Air Radar | Content-specific: its **skill** boosts fleet AA/air power; good in air-heavy stages, not universal (AA pressure; skill proc; content-specific) | CL aux **20.7**/medium on `aa14`; warns skills-not-modeled | **partially-aligned** — sees AA stat, misses the skill and content |
| **1600** Rammer | Reload aux; situational (reload; niche) | CL aux **4.6**/medium; `rld` left **unmatched**, matched only `fp2` | **misaligned** — its defining stat (reload) is discarded (demand-profile gap) |
| **17020** F2A Buffalo | Worst fighter; a fighter's value is air control/interception, not the AVI stat (aircraft payload; not recommended) | **2.4**/medium on `avi5`; warns aircraft-not-modeled | **not-evaluable** |
| **96000** SY-1 Missile | DDG-exclusive special missile gear (unique restriction; ship-specific) | Rejected on a plain DD (allow+restrict both name `dd`); **no DDG hull exists in master** | **aligned** (legality special-case); **not-evaluable** (value) |
| **1000** Ship Maintenance Facility | AR-only repair aux (unique restriction; survivability) | Not scenario-run; AR-hull-only — the engine rejects it on any non-AR ship | **aligned** (legality) |

Tally: **aligned 4** (11280, 1060, 96000, 1000) · **partially-aligned 3** (34160,
16000, 1100) · **not-evaluable 6** (12000, 13000, 15200, 14000, 34100, 17020) ·
**misaligned 1** (1600).

## What the system correctly discovered (unprompted)

- **Legality and placement** — BB-secondary placement for CL/DD guns, rejection
  of a sub-only gun as a DD main gun, missile hull restriction, AR-only auxiliary.
  This is source-backed and reliable.
- **Stat-genuine items** — where an item's value really is its stat block (the
  AP Shell), stat-fit lands the right conclusion for the right reason.
- **Honest uncertainty** — it emits `weapon-performance-not-modeled`,
  `aircraft-performance-not-modeled`, and `equipment-skills-not-modeled` wherever
  it is blind, so a low/zero score is never mistaken for "evaluated and weak".

## What the system missed

- **Raw weapon combat value** — empty-stat guns (12000, 13000, 16000) are
  invisible; stat-bearing guns are scored on an incidental FP/TRP line, not on
  damage, reload/fire-rate, coefficient, or armor modifier.
- **Armor modifier / ammo type** — the Type 3 shell's anti-light trait and AP
  vs heavy are not represented; content matchups cannot be judged.
- **Gear skills** — Air Radar's AA aura *is* its value; the AP Shell and Ship
  Maintenance skills are ignored.
- **Aircraft payload / air control** — a fighter/bomber's real contribution.
- **Demand coverage** — `rld` is not demanded for CL/CA, so reload gear is
  under-credited on those hulls (the Rammer misalignment).

## Data / modeling gaps, ranked

1. **Weapon combat performance** (damage, reload/fire-rate, coefficient,
   `armor_mod`, barrage) — the dominant gap; blocks 6 fixtures outright and
   weakens the "for the right reason" verdict on others. The data is **already
   local**: the MrLar `weapon` object is structured and per-enhancement (see
   [equipment-data-inventory.md](equipment-data-inventory.md)).
2. **Armor modifier / ammo type** — a subset of (1); drives content/armor
   matchups (Type 3, AP shells, HE vs armor).
3. **Gear skill / special-effect metadata** — Air Radar, AP Shell, Ship
   Maintenance; needed for aura/proc items.
4. **Aircraft payload / performance** — fighters and bombers.
5. **Content profile** (AA-heavy / boss / campaign) — many "good" items are
   content-specific, and the engine is context-free. Premature before (1).
6. **Demand-profile coverage tuning** — add `rld` (and review others) to the
   relevant hulls in `ship-state/demand.ts`. Cheap, local, fixes the Rammer case.

## Recommended next implementation slice

**A — Normalize weapon performance** ✅ **Done** — `equipment.weaponPerformance`
(534 non-aircraft weapons: `damage`/`reload`/`coefficient` series,
`armorModifiers`, `count`/`ammo`/`bulletType`/`range`, `barrageIds` refs). Source
facts, no DPS.

**B — Normalize aircraft payload/performance** ✅ **Done** —
`equipment.aircraftPerformance` (180 aircraft: plane stats + `armaments[]` payload
with source-derived `kind`). Source facts, no airstrike math.

**Next:** an Equipment Fit Engine **v1** that *consumes* both blocks via
`getEquipmentWeaponPerformanceAtLevel()` /
`getEquipmentAircraftPerformanceAtLevel()` — the `not-evaluable` fixtures above
become evaluable only once the engine reads these facts (it still does not). C
(equipment skills) remains open; a stage enemy-data audit would let armor
modifiers be matched to content; E (owned-inventory ranking) would still ship a
ranker blind to combat until v1 lands.

## Limitations

- Community reasoning is summarized from general gear-guide consensus, offline;
  it is directional, not a citation set, and item metas shift over time.
- One scenario per item (its most relevant slot); a few items (Ship Maintenance
  Facility, the missile) have no clean fixture ship in master and are judged on
  legality alone.
- The audit measures the current engine as-is; it deliberately changes nothing.
