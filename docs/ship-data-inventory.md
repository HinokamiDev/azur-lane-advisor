# Ship data inventory

What this repository actually knows about a **ship**, and what it does not.

Measurement and gap analysis only. It builds no model, ranks no ship, and
recommends no fleet. Regenerate every number with:

```
npm run ships:audit
```

Local files only — no network, and it never reads `.local/` or any account data.

## Executive summary

**57 ship facts audited: 36 normalized, 12 upstream-only, 9 missing from every
local source.**

**Limit-break stages are now normalized.** Every ship carries
`limitBreakStages[]` — each stage with its own stats, equipment slots, skill ids,
oil cost, star count, level gate and level cap, plus an explicit identity that is
never positional. This closes the correctness hazard the previous audit found.

### Why the mixed basis was unsafe

The three top-level fields were read from **different limit-break stages of the
same ship**, and nothing said so:

| Field | Read from | |
| --- | --- | --- |
| `baseStats` | MrLar `stats[0]` | limit break **0** |
| `equipmentSlots` | MrLar `slots[last]` | limit break **3** |
| `skillIds` | MrLar `skills[last]` | limit break **3** |

Reading `baseStats` alongside `equipmentSlots` pairs an **un-limit-broken stat
block** with a **fully limit-broken slot layout**. That is not a rounding error,
and it is not an edge case. Measured across the corpus:

- **874 / 874** multi-stage ships have equipment slots that change with limit break,
- **841** have stats that change,
- **604** *gain a skill*.

Laffey is the whole problem in one row: at LB0 she is `hp 319` with slot-1
efficiency `1.2`; at LB3 she is `hp 786` with `1.4`. Pairing the two overstates
her systematically — and it flatters, so it would never look wrong.

### What changed

- **`limitBreakStages[]`** — the honest way to read a ship. One stage, one
  coherent set of numbers.
- **`ship.basis`** — the legacy fields are **preserved** (nothing breaks), but each
  now declares which stage it came from, and `basis.mixed` is `true` for the 874
  ships where they disagree. The bug can no longer happen *silently*.
- **`getShipStat()` / `shipAtStage()`** in `src/normalization/ship-stats.ts` —
  safe accessors that return `null`, never `NaN`.
- **Oil cost** — normalized per stage, 877/877.
- **Armor** — now explicit as `{ code, label }`. The **label is `null` and
  deferred**: no local source names the classes, and naming them would be game
  knowledge, not data.

**Retrofit effects remain NOT normalized.** That is the next slice.

## Sources inspected

| Source | Records | What it uniquely holds |
| --- | ---: | --- |
| `data/generated/master/ships.json` | 877 | the normalized record this audit measures |
| MrLar `data/ships.json` | 877 (100%) | **PRIMARY.** per-LB stats/slots/skills, `lb_data` (oil!), `retro` nodes, growth |
| Lycoris (AzurAPI) `ships.json` | 752 (85.7%) | precomputed `level100`/`level120` stats, `obtainedFrom`, voice, wiki url |
| Fernando `ship.json` | 750 (85.5%) | `growth`, `breakout`, `enhance`, `obtain`, `hexagon` |
| ShareCfg `ship_data_trans.json` | 107 | retrofit nodes (second opinion on MrLar `retro`) |
| ShareCfg `ship_data_strengthen.json` | 819 | enhance / strengthen values |
| ShareCfg `ship_data_group.json` | 851 | variant grouping |
| asset catalog `assets/ships.json` | 829 (94.5%) | painting + thumbnail **URL references only** |

**Empty stubs — measured, not assumed:**

| File | Bytes | Consequence |
| --- | ---: | --- |
| `ShareCfg/ship_data_statistics.json` | 2 (`[]`) | the game's real stat table is **not** in the sparse checkout |
| `ShareCfg/ship_data_template.json` | 2 (`[]`) | — |
| `ShareCfg/ship_data_breakout.json` | 2 (`[]`) | **the game's limit-break table is unavailable.** MrLar `lb_data` is the *only* source |

This is the same pattern as `buffCfg` / `skillCfg` in the skill audit: the
authoritative game tables live in `EN/GameCfg/`, which is excluded from the
checkout. `GameCfg/` is **absent** in this working copy.

## Already normalized (36 facts)

| Category | Facts |
| --- | --- |
| identity | canonical id, names (en/cn/jp/code), rarity, hull type, faction, class name, variant flags (`isMeta` / `isCollab` / `isResearch` / `isMuSeries`) |
| formation | `formationSide` (main 288 / vanguard 541 / submarine 48) |
| **limit break** | **`limitBreakStages[]`: per-stage stats, slots, skills, oil, stars, level gate, level cap** |
| stats | base stat block, **armor `{code,label}`**, luck, speed |
| skills | `skillIds`, **per-stage skill unlock**, skill names/params, inferred stat-buff effects |
| equipment | slot count, allowed types, efficiency/mounts/preload, **per-stage slot progression**, default equipment, `uniqueAugmentId` |
| fleet tech | tech points, **tech stat bonuses** (stat + value + affected hulls) |
| assets | icon ref, skin ids, painting/thumbnail URL refs |
| metadata | release date, servers (EN/JP/CN), **per-field provenance** |

### The limit-break stage shape

```jsonc
{
  "stage": 0,                    // limit breaks PERFORMED. 0 = base
  "code": "lb0",                 // stable; identity is never positional
  "sourceStageId": 101171,       // MrLar lb_data[].id — unique within the ship
  "isBase": true, "isMax": false,
  "stars": 2, "starMax": 5,
  "minLevel": 0,                 // level required to perform this break
  "levelCap": 70,                // NULL at max: the source's 0 is a sentinel
  "oilCost": { "start": 1, "end": 3 },
  "stats": { "hp": 319, "fp": 19, ... },   // sparse by hull
  "skillIds": [10410],
  "equipmentSlots": [ { "slotIndex": 1, "efficiency": 1.2, ... } ]
}
```

**Stage counts (source truth, preserved):** 874 ships have 4 stages; **3 have 1** —
the training Bulins (`Universal Bulin`, `Prototype Bulin MKII`,
`Specialized Bulin Custom MKIII`), which cannot limit break at all. For them base
*is* max, so `basis.mixed` is `false`.

**`levelCap`** is `null` at the final stage. MrLar writes a literal `0` there for
"no further cap", and a ship capped at level zero is not a thing — storing the raw
`0` would read as "cannot be levelled". The sentinel is translated once, in
normalization, and never propagated.

### Top-level fields: preserved, and now self-describing

The three legacy fields are **unchanged** — no consumer breaks — but each now
declares its basis:

```jsonc
"basis": {
  "baseStats":      "limit-break-0",
  "equipmentSlots": "max-limit-break",
  "skillIds":       "max-limit-break",
  "mixed": true            // computed: true for the 874 multi-stage ships
}
```

`basis.mixed` is **computed, not declared**. Validation asserts the legacy fields
remain an exact *view* of the stages they claim — if they ever drift, `basis`
becomes a lie, which is worse than having no basis at all.

**Prefer `limitBreakStages`.** The top-level fields still mix stages; they are a
legacy convenience, and pairing `baseStats` with `equipmentSlots` still overstates
a ship. It simply cannot happen silently any more.

### How to read sparse stats

A stat a hull does not have is an **absent key** — not `0`, not `null`. Zero would
be a lie: it is not "zero firepower", it is "firepower does not apply to this
hull". Carriers have no `fp` (126 ships); only 141 ships have `avi`; `range` is
absent on **all 877**.

Raw property access still bites — `stats.fp + buff` on a carrier is `NaN`,
silently. Read stats through `src/normalization/ship-stats.ts`:

```ts
getShipStat(ship, "fp", "max")   // number | null — never NaN
shipAtStage(ship, "base")        // stats + slots + skills from ONE stage
```

`null` means *not applicable / not stated*. It is never coerced to a number.

### Armor: a code, label deferred

`armor: { code: 0|1|2, label: null }`.

No local source names the classes. Fernando independently encodes the same
three-way split — offset by one (`1/2/3`), correlating **1:1 across every matched
ship** (419/214/117, no cross-contamination) — which corroborates that armor is a
three-class **category** and not a magnitude, but still does not name it. Calling
these "light / medium / heavy" would be game knowledge, not data, so the label
mapping is **deferred**, and validation *fails* if a label ever appears.

`baseStats.armor` sits beside `hp` and `fp` for source fidelity, but it is **not a
magnitude**: never scale it, sum it, or buff it.

### Research/PR ships

33 multi-stage ships have **identical stats across all stages**. Every one is a
research/PR ship — their stats do not scale with limit break upstream. Source
truth, preserved, not a parse bug.

`range` is in the schema and **null on all 877 ships** — schema-present and
data-absent.

## Upstream but NOT normalized (12 facts)

Everything below already exists in a local file. None of it needs a new source.

| Fact | Coverage | Source | Shape | Priority |
| --- | ---: | --- | --- | --- |
| **retrofit node graph** | 107 (12.2%) | MrLar `retro.nodes[]`, ShareCfg `ship_data_trans` | structured | **high** |
| **retrofit stat / slot / skill changes** | 107 (12.2%) | MrLar `retro.stats.flat`, `.slots[].efficiency`, `.skills[]` | structured | **high** |
| **stat growth / scaling coefficients** | 877 (100%) | MrLar `stats[].scaling`, Fernando `growth` | structured | **high** |
| **level 100 / 120 stat block** | 752 (85.7%) | Lycoris `stats.level100/level120` | structured | **high** |
| limit-break effects (`upgrade_text` prose) | 874 (99.7%) | MrLar `upgrade_text` | **prose** | medium |
| class tags (`big seven`) | 827 (94.3%) | MrLar `tags[]` | structured | medium |
| enhance / strengthen values | 827 (94.3%) | MrLar `stats[].strengthen`, ShareCfg | structured | medium |
| acquisition source | 752 (85.7%) | Lycoris `obtainedFrom` | **prose** | medium |
| drop map list | 125 (14.3%) | Lycoris `obtainedFrom.fromMaps` | **prose** | low |
| tech class / group | 742 (84.6%) | MrLar `fleet_tech.sort_data` | structured | low |
| voice actor | 752 (85.7%) | Lycoris `misc.voice` | prose | low |
| wiki url | 752 (85.7%) | Lycoris `wikiUrl` | prose | low |

Two things worth calling out:

- **Retrofit changes the skill list, and we still do not model it.** `retro.skills`
  is `[{replace: null, with: 11210}]` — a retrofitted Laffey gains a skill that is
  **not in `skillIds`**, at any stage. We store only `hasRetrofit` and the level/LB
  gate. **107 ships.** This is the next slice.
- **Limit-break *effects* no longer need prose parsing.** `upgrade_text` is prose,
  but the per-stage arrays are now normalized — **diffing adjacent
  `limitBreakStages` yields the effects structurally**, without reading a word.

## Missing from every local source (9 facts)

| Fact | Priority | Note |
| --- | --- | --- |
| **alternate-form / variant LINK** | **high** | We know a ship *is* a retrofit/META/μ variant. We do **not** store *which ship it is a variant of*. The edge does not exist. `ship_data_group` (851 rows) is the candidate source |
| build time / construction pool | medium | `ship_data_create_material` describes **pool categories**, not per-ship build time. Absent everywhere |
| position restrictions within a side | low | skill prose says "frontmost"; that is not data |
| stat caps | low | no local source states one |
| submarine OXY / AMO | low | no OXY/AMO stat field exists on any ship record |
| unique-equipment restrictions | low | nothing beyond slot types |
| limited vs permanently available | low | no availability windows |
| chibi / spine / L2D | low | `ship_l2d` / `ship_spine_shift` exist but are not wired to the asset catalog |
| artist / illustrator | low | **measured: 0 of 752** Lycoris records carry one. `misc` holds voice only |

## Sample dossiers

Picked **by rule** from the live corpus — role filter, minus training Bulins,
minus anything an earlier role claimed, then lowest canonical id. Never by
memory, so a corpus change shows up as a different ship rather than a stale name.

| Role | Ship | Hull · Rarity · Faction | Normalized | Upstream-only | Missing |
| --- | --- | --- | ---: | ---: | ---: |
| common / early | **Cassin** `10103` | dd · common_t2 · eagle_union | 28 | 17 | 9 |
| SR/SSR main fleet | **Green Heart** `1010008` | cv · super_rare · neptunia | 23 | 13 | 9 |
| vanguard | **Neptune** `1010001` | cl · elite · neptunia | 24 | 12 | 9 |
| submarine | **Minato Aqua** `1050003` | ss · super_rare · hololive | 25 | 13 | 9 |
| retrofit-capable | **Downes** `10104` | dd · common_t2 · eagle_union | 27 | 17 | 9 |
| META / alternate form | **Hunter META** `970101` | dd · elite · meta | 26 | 10 | 9 |
| collab / special faction | **Noire** `1010002` | ca · elite · neptunia | 23 | 12 | 9 |

Read the pattern, not the individual rows:

- Every ship is missing the **same 9** facts — they are gaps in the *sources*,
  not in any one ship.
- **Cassin and Downes** (both retrofit-capable) carry the most upstream-only
  facts (17), because a retrofit ship additionally has an unnormalized node
  graph, flat stat bonuses and skill replacement sitting in MrLar `retro`.
- **Green Heart** (a carrier) is the sparse-stat case: no `fp`, no `trp`, no
  `asw`. The keys are simply absent, which is exactly the `NaN` hazard above.
- **Hunter META** has the fewest upstream-only facts (10) — not because we know
  more about it, but because META ships fall outside Lycoris entirely, so the
  level-100/120 stats, acquisition source and voice are not merely unnormalized,
  they are *unavailable*. Coverage thins exactly where the roster is newest.

Run `npm run ships:audit` for the per-fact breakdown behind each row.

## Optimizer relevance ranking

**Done in this slice** — limit-break stages, per-stage stats/slots/skills, oil
cost, explicit basis metadata, safe stat accessors, armor as an explicit code.

**High — an advisor is still not credible without these**

1. **Retrofit effects.** 107 ships. A retrofit changes stats, slots *and skills* —
   and a retrofitted ship's real skill list is not derivable today. **Next slice.**
2. **Stat basis at a comparable level.** Stages give us LB0..LB3, but a ship is
   fought at level 100/120, not level 1. Either normalize Lycoris's precomputed
   `level100`/`level120` (85.7%) or the growth coefficients (MrLar, 100%).
3. **Variant link.** Required to reason about a ship and its alternate forms as
   one account entity. The edge still does not exist.
4. **Armor label mapping.** The code is explicit now; it still cannot be *reasoned*
   about until a source names the classes.
5. Already usable: **oil cost**, **per-stage slot efficiency**, **fleet-tech stat
   bonuses**, faction / class / hull / formationSide (needed by the deferred
   skill-target families in `docs/skill-data-audit.md`).

**Medium** — acquisition source, class tags, enhance values, build time,
server availability.

**Low** — voice, wiki url, drop maps, chibi/L2D, artist, stat caps, availability
history.

## Recommended next normalization slices

**None is implemented by this task.**

1. **Normalize the retrofit effect** (MrLar `retro`) — *the next slice*.
   Flat stat bonuses, slot efficiency deltas, skill **replacement**, and the node
   DAG. 107 ships have a retrofit and we store only a boolean and a level gate, so
   a retrofitted ship's real skill list is not currently derivable at all. It is
   also the last structured MrLar ship fact left on the floor.

2. **Normalize the max-level stat basis.**
   The stages compare ships at LB0..LB3; an advisor compares them at level 120.
   Lycoris's precomputed `level100`/`level120` is the honest path (85.7% coverage,
   community-derived — both facts must be recorded, not hidden).

3. **Normalize the variant link** (ShareCfg `ship_data_group`, 851 rows).
   We know a ship *is* a retrofit/META/μ variant; we still do not store *which ship
   it is a variant of*.

**Deliberately not next: stat growth projection.** The coefficients exist
(`stats[].scaling`), but the *level formula that consumes them is in no local
source*. It must be sourced and recorded as an explicit decision — never
reverse-engineered by curve-fitting, which would be inventing a game rule.

## Limitations

- **Coverage percentages are per-ship presence, not correctness.** A fact at 100%
  means every ship has *a value*, not that the value is right.
- **`optimizerSafe: false` is not "the data is wrong."** It means: do not feed
  this to an advisor as-is. An unmapped code, prose, or partial coverage all earn
  the flag.
- **The stages fix the BASIS, not the LEVEL.** `limitBreakStages` compares ships
  at LB0..LB3; it says nothing about level 100/120. A ship read at max limit break
  is still a level-1 ship with max slots.
- **The top-level fields still mix stages.** They are preserved for compatibility
  and are now self-describing, but `basis.mixed` is `true` for 874 ships. Prefer
  `limitBreakStages` / `shipAtStage()`.
- **Retrofit effects are still not normalized.** `retrofit.hasRetrofit` is a flag,
  not an effect.
- **Lycoris and Fernando are community/wiki-derived** and cover ~85% of the
  roster. MrLar is the only source at 100%. Anything sourced from the former two
  inherits both a provenance downgrade and a coverage hole, and normalization
  must record which.
- **Prose is not data.** `obtainedFrom` ("Light ship Construction", "Medal Shop")
  is a label, not a rule. It is fine for display and not fine for logic.
- The **audit** reads local files only, writes nothing, and never opens `.local/`
  or any account file.
