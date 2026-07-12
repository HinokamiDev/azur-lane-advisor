# Ship data inventory

What this repository actually knows about a **ship**, and what it does not.

Measurement and gap analysis only. It builds no model, ranks no ship, and
recommends no fleet. Regenerate every number with:

```
npm run ships:audit
```

Local files only — no network, and it never reads `.local/` or any account data.

## Executive summary

**57 ship facts audited: 31 normalized, 17 upstream-only, 9 missing from every
local source.**

The headline is not a coverage number. It is that **two normalized fields are
already unsafe to use**, and nothing in the record says so:

1. **The record mixes limit-break stages.** `baseStats` is read from MrLar
   `stats[0]` (limit break **0**), while `equipmentSlots` and `skillIds` are read
   from `[last]` (limit break **3**). 874 ships have more than one stage upstream,
   so this is the normal case, not an edge case. A consumer that reads
   `baseStats` alongside `equipmentSlots` is pairing an **un-limit-broken stat
   block** with a **fully limit-broken slot layout**. Slot efficiency and mounts
   both grow with limit break, so the error is systematic and it flatters ships.
2. **The stat block is sparse by hull, and the schema does not say so.** A stat a
   hull does not have is an **absent key** — not `null`, not `0`. Carriers have no
   `fp` (126 ships); only 141 ships have `avi`; `range` is absent on **all 877**.
   `baseStats.fp + buff` on a carrier yields `NaN`, silently.

Both must be fixed before any advisor reads these fields. Everything else in this
document is ordinary coverage work by comparison.

The good news: the upstream data is *rich*. MrLar carries oil cost, per-stage
stats/slots/skills, growth coefficients and a structured retrofit node graph —
all of it dropped on the floor today, none of it requiring a new source.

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

## Already normalized (31 facts)

Fully structured, populated, and safe to use:

| Category | Facts |
| --- | --- |
| identity | canonical id, names (en/cn/jp/code), rarity, hull type, faction, class name, variant flags (`isMeta` / `isCollab` / `isResearch` / `isMuSeries`) |
| formation | `formationSide` (main 288 / vanguard 541 / submarine 48) |
| stats | base stat block, armor, luck, speed |
| skills | `skillIds`, skill names/params, inferred stat-buff effects |
| equipment | slot count, allowed types, efficiency/mounts/preload, default equipment, `uniqueAugmentId` |
| fleet tech | tech points, **tech stat bonuses** (stat + value + affected hulls) |
| assets | icon ref, skin ids, painting/thumbnail URL refs |
| metadata | release date, servers (EN/JP/CN), **per-field provenance** |

Two of these are normalized but **flagged UNSAFE** (see the executive summary):
`baseStats` / `armor` (stage mixing, and `armor` is a bare `0/1/2` integer with
**no code mapping** — almost certainly light/medium/heavy, but nothing local
*says* so, so it must be sourced rather than assumed), and
`equipmentSlots.efficiency` (stage mixing).

`range` is in the schema and **null on all 877 ships**. It is schema-present and
data-absent — the report counts it as 0.

## Upstream but NOT normalized (17 facts)

Everything below already exists in a local file. None of it needs a new source.

| Fact | Coverage | Source | Shape | Priority |
| --- | ---: | --- | --- | --- |
| **oil cost** | 877 (100%) | MrLar `lb_data[].oil {start,end}` | structured | **high** |
| **limit-break stages** (stars, max_level, min_level, oil) | 877 (100%) | MrLar `lb_data[]` | structured | **high** |
| **stat growth / scaling coefficients** | 877 (100%) | MrLar `stats[].scaling`, Fernando `growth` | structured | **high** |
| **per-LB stat blocks** (LB0..LB3) | 874 (99.7%) | MrLar `stats[0..3]` | structured | **high** |
| **per-LB slot progression** | 874 (99.7%) | MrLar `slots[0..3]` | structured | **high** |
| **skill unlock stage** | 874 (99.7%) | MrLar `skills[0..3]` | structured | **high** |
| **limit-break effects** | 874 (99.7%) | `upgrade_text` (prose) + the arrays above (structured) | mixed | **high** |
| **level 100 / 120 stat block** | 752 (85.7%) | Lycoris `stats.level100/level120` | structured | **high** |
| **retrofit node graph** | 107 (12.2%) | MrLar `retro.nodes[]`, ShareCfg `ship_data_trans` | structured | **high** |
| **retrofit stat / slot / skill changes** | 107 (12.2%) | MrLar `retro.stats.flat`, `.slots[].efficiency`, `.skills[]` | structured | **high** |
| class tags (`big seven`) | 827 (94.3%) | MrLar `tags[]` | structured | medium |
| enhance / strengthen values | 827 (94.3%) | MrLar `stats[].strengthen`, ShareCfg | structured | medium |
| acquisition source | 752 (85.7%) | Lycoris `obtainedFrom` | **prose** | medium |
| drop map list | 125 (14.3%) | Lycoris `obtainedFrom.fromMaps` | **prose** | low |
| tech class / group | 742 (84.6%) | MrLar `fleet_tech.sort_data` | structured | low |
| voice actor | 752 (85.7%) | Lycoris `misc.voice` | prose | low |
| wiki url | 752 (85.7%) | Lycoris `wikiUrl` | prose | low |

Three things worth calling out:

- **Skill unlock is structural, and we throw it away.** MrLar `skills` is an
  array *per limit break* — `[[10410], [10410,29051], [10410,29051], [10410,29052]]`.
  The unlock stage is right there. Normalization flattens to the last stage, so
  "which skills does this ship have at LB1?" is currently unanswerable.
- **Retrofit changes the skill list, and we do not model it.** `retro.skills` is
  `[{replace: null, with: 11210}]` — a retrofitted Laffey gains a skill that is
  **not in `skillIds`**. We store only `hasRetrofit`.
- **Limit-break effects need no prose parsing.** `upgrade_text` is prose, but
  `stats` / `slots` / `skills` are already arrays per stage. **Diffing adjacent
  stages yields the effects structurally**, without reading a word.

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

**High — an advisor is not credible without these**

1. **Fix limit-break mixing.** Not a gap; a correctness bug. Everything below
   inherits it.
2. **Stat basis at a comparable level.** Either normalize `level100`/`level120`
   (Lycoris, 85.7%) or the growth coefficients (MrLar, 100%). Comparing ships at
   level 1 is comparing nothing.
3. **Oil cost.** Any notion of *efficiency* is impossible without sortie cost.
4. **Armor code mapping.** A bare `0/1/2` cannot be reasoned about.
5. **Retrofit effects.** 107 ships; a retrofit changes stats, slots *and skills*.
6. **Limit-break stages + slot progression.** The efficiency numbers an optimizer
   multiplies by.
7. **Skill unlock stage.** "Does this ship have that buff yet?" is unanswerable.
8. **Variant link.** Required to reason about a ship and its alternate forms as
   one account entity.
9. Already usable: **fleet-tech stat bonuses** (structured, account-wide),
   faction / class / hull / formationSide (needed by the deferred skill-target
   families in `docs/skill-data-audit.md`).

**Medium** — acquisition source, class tags, enhance values, build time,
server availability.

**Low** — voice, wiki url, drop maps, chibi/L2D, artist, stat caps, availability
history.

## Recommended next normalization slices

Three, small, in order. **None is implemented by this task.**

1. **Resolve the limit-break basis, then normalize the stat block.**
   Make the stage *explicit* — either per-LB blocks or one declared stage
   everywhere. Add `oil` (MrLar `lb_data[].oil`) and give `armor` a code mapping.
   Also make hull-sparse stats explicit rather than absent keys. This is a
   correctness fix first and a coverage win second.

2. **Normalize the limit-break table** (MrLar `lb_data[]`).
   `stars` / `star_max` / `max_level` / `min_level` / `oil`, per stage. Fully
   structured, **single-source** (ShareCfg's table is an empty stub), so there is
   no conflict to reconcile. Unlocks both max-level projection and sortie cost.

3. **Normalize the retrofit effect** (MrLar `retro`).
   Flat stat bonuses, slot efficiency deltas, skill **replacement**, and the node
   DAG. 107 ships have a retrofit and we store only a boolean — so a retrofitted
   ship's real skill list is not currently derivable at all.

**Deliberately not next: stat growth projection.** The coefficients exist
(`stats[].scaling`), but the *level formula that consumes them is in no local
source*. It must be sourced and recorded as an explicit decision — never
reverse-engineered by curve-fitting, which would be inventing a game rule. Until
then, Lycoris's precomputed `level100`/`level120` is the honest path, with its
85.7% coverage stated rather than hidden.

## Limitations

- **Coverage percentages are per-ship presence, not correctness.** A fact at 100%
  means every ship has *a value*, not that the value is right.
- **`optimizerSafe: false` is not "the data is wrong."** It means: do not feed
  this to an advisor as-is. Stage mixing, an unmapped code, prose, or partial
  coverage all earn the flag.
- **Lycoris and Fernando are community/wiki-derived** and cover ~85% of the
  roster. MrLar is the only source at 100%. Anything sourced from the former two
  inherits both a provenance downgrade and a coverage hole, and normalization
  must record which.
- **Prose is not data.** `obtainedFrom` ("Light ship Construction", "Medal Shop")
  is a label, not a rule. It is fine for display and not fine for logic.
- This audit **reads local files only**, writes nothing, and does not modify
  normalization. It never opens `.local/` or any account file.
