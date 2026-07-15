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

**Retrofit effects are now normalized — as deltas.** They are **not** applied to
`baseStats`, `limitBreakStages`, `skillIds` or `equipmentSlots`. See
[Retrofit effects](#retrofit-effects).

**Applied Ship State v0 is the safe replacement for the legacy top-level fields.**
`shipAtAppliedState(ship, {limitBreakStage, retrofitMode})` gives one coherent
ship — a single limit-break stage, with or without the full retrofit. Future
advisor/scoring code must read that, **not** `baseStats` / `equipmentSlots` /
`skillIds`. See [Applied Ship State v0](#applied-ship-state-v0).

## Sources inspected

| Source | Records | What it uniquely holds |
| --- | ---: | --- |
| `data/generated/master/ships.json` | 877 | the normalized record this audit measures |
| MrLar `data/ships.json` | 877 (100%) | **PRIMARY.** per-LB stats/slots/skills, `lb_data` (oil!), `retro` nodes, growth |
| MrLar `data/ship_retro_cost.json` | 107 | **retrofit COSTS.** coins / duplicates per node, blueprints per *stage* |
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

## Retrofit effects

**107 ships** have a retrofit. Their effects are normalized as **deltas** under
`ship.retrofit.effects` (`null` on the other 770).

### Source

Two MrLar files, joined by node letter — nothing else:

| File | What it gives |
| --- | --- |
| `data/ships.json` → `retro` | the node graph, stat bonuses, skill changes, slot changes, ghost equipment, hull change |
| `data/ship_retro_cost.json` | per-node coins / duplicate copies, and per-**stage** item costs |

No wiki, no prose parsing, no external source. Both carry provenance on the
`retrofit` field.

### Shape

```
retrofit: {
  hasRetrofit, retrofitId, minLevel, minLimitBreak,   // unchanged, backward-compatible
  effects: {
    minLevel, minLimitBreak, powerBonus, retrofitShipId,
    hullChange: { from, to } | null,                  // 9 ships (Fusou BB -> BBV)
    statBonuses:          [{ stat, value }],          // canonical stat codes only
    skillChanges:         [{ kind, skillId, replacesSkillId }],
    equipmentSlotChanges: [{ slotIndex, efficiencyDelta, mountDelta,
                             preloadDelta, equipmentTypes, defaultEquipmentId }],
    ghostEquipment:       [{ equipmentId, level, efficiency }],
    nodes: [{
      nodeId, name, parentNodeIds, minLevel, minLimitBreak, position,
      iconRef, isInfinite,
      stages:       [{ stage, descriptions, items: [{ itemId, amount }] }],
      requirements: { coins, duplicateCopies } | null,
    }],
    unsupportedStatFields, unsupportedFields,         // read, REPORTED, not guessed
    graph:   { duplicateNodeIds, missingParentNodeIds, cyclicNodeIds },
    summary: { nodeCount, stageCount, totalStatBonuses, addedSkillIds,
               replacementSkillIds, replacedSkillIds, slotsChanged,
               totalCoins, totalDuplicateCopies, totalItems },
  }
}
```

### What is structured

| | Count |
| --- | ---: |
| retrofit ships | 107 |
| nodes | 1225 (11 or 12 per ship) |
| **buyable stages** | 1616 (854 single-stage nodes, 351 two-stage, 20 three-stage) |
| stat bonuses | 107/107 ships, canonical codes only (`hp` on every one) |
| skill changes | 106/107 ships — **108 added, 26 replaced**, 0 unknown |
| slot changes | 107/107 ships, 241 deltas (228 efficiency, 31 mount, 21 type, 4 preload, 2 default) |
| nodes with a cost row | 1225/1225 |
| hull changes | 9 |
| graph: duplicate ids / dangling parents / cycles | **0 / 0 / 0** |

**A node is not atomic.** It has 1–3 stages, and *each stage has its own
description and its own item cost*. `descriptions` (ships.json) and `items`
(the cost file) are index-aligned per node — the lengths agree for all 1225
nodes — which is what makes the join safe.

**Skill changes keep both ids.** `{kind: "replaced", skillId: 15210,
replacesSkillId: 11040}` says what the ship *gains* **and** what it *loses*. A
consumer told only "gains 15210" could not work out that 11040 goes away. All
160 skill references resolve against normalized skills; a dangling one would land
in `reports/invalid-references.json`, never be dropped.

### What remains unavailable

- **Per-node / per-stage stat bonuses.** A stage's effect exists *only as prose*
  (`"+5 trp"`). The structured numbers are retrofit-level **totals**. Splitting a
  total back across stages by reading the prose would be an invention, so
  `descriptions` is preserved verbatim and never parsed.
- **`coins` is ambiguous on a multi-stage node.** The source gives one scalar per
  *node* while items are per *stage*, and never says whether the coins are charged
  once or per stage. Recorded exactly as stated; `summary.totalCoins` counts it
  **once per node**. A consumer needing the true cost must resolve this
  deliberately.
- **`retro.stats.*` other than `flat` are NOT bonuses.** They are a hull-conversion
  **rebase** (a whole new base stat block for the converted hull — Mogami's
  `hp: 1840` is her retrofitted *base*, not a `+1840` bonus) or a nested alternate
  form (`ddg_m`, the An Shan-class DDG main-fleet variant). Merging them into
  `statBonuses` would double-count a rebase as a bonus. Only the field *names* are
  kept, in `unsupportedStatFields`, and the audit reports every one.
- **`retro.date`, `retro.tags`, `retro.gift_dislike`** are read and reported in
  `unsupportedFields`, not modelled.
- **Item ids are MrLar item ids** (blueprints, parts). There is no normalized item
  catalog yet, so they are stored as raw ids.

### Deltas are NOT applied

`baseStats`, `limitBreakStages`, `skillIds` and `equipmentSlots` are all
**pre-retrofit**, and `ship.basis.retrofitApplied` is a literal `false` saying so
in the data itself. Nothing in normalization applies a retrofit delta.

A retrofitted ship's real skill list is now **derivable** — apply
`skillChanges` to `skillIds` — but deriving it is the consumer's deliberate act.

### Applying them

Do not layer these deltas by hand — **use Applied Ship State v0** (below). It is
the one place that knows a hull change re-derives `formationSide`, that a
replacement removes the old skill, and that a `retro.stats` rebase is not a bonus.

## Applied Ship State v0

`src/ship-state/applied.ts` — `shipAtAppliedState(ship, options)`.

**This is the safe input for any future advisor or scoring code.** It is a
*runtime derivation*: nothing is written back into master data, and the ship it
reads is never mutated.

### Why the legacy top-level fields are unsafe for scoring

`ship.baseStats`, `ship.equipmentSlots` and `ship.skillIds` are a **compatibility
view with a mixed basis**: the stats are un-limit-broken (LB0) while the slots and
skills are fully limit-broken. `basis.mixed` is `true` for **874 of 877 ships**.
Reading them together describes a ship that **never exists** — a level-1 stat
block bolted to a max-limit-break slot layout. Scoring off them scores a fiction.

Applied state reads **one stage**, so the bug is not merely discouraged — it is
unrepresentable.

### Inputs

```ts
shipAtAppliedState(ship, {
  limitBreakStage: "base" | "max" | 0 | 1 | 2 | 3,  // never an array position
  retrofitMode:    "none" | "full",
  hulls?:  HullType[],   // master hulls.json — needed only for a hull change
  skills?: Skill[],      // optional; when given, applied skill ids are checked
})
```

Returns a **result**, not a throw:
`{ok: true, state}` or `{ok: false, error}`. It is rejected — clearly, never with
a silent fallback to a different ship — when the limit-break stage does not exist
(`unknown-limit-break-stage`) or when `"full"` is asked of a ship with no retrofit
(`ship-has-no-retrofit`).

### Output

`AppliedShipState`: `shipId`, `name`, `limitBreakStage`, `retrofitMode`,
`hullType`, `formationSide`, `rarity`, `faction`, `className`, `stats`,
`skillIds`, `equipmentSlots`, `oilCost`, `armor`, `appliedSources`, `warnings`.

Helpers: `getAppliedShipStat()` (returns `null`, **never NaN**),
`listAppliedSkills()`, `listAppliedEquipmentSlots()`, `validateAppliedSkills()`.

### Supported: no/full retrofit only

| Mode | Behaviour |
| --- | --- |
| `"none"` | exactly the selected stage: its stats, skills, slots, oil. Hull and side untouched. |
| `"full"` | the stage, plus **every** structured retrofit delta. |

**Partial retrofit is NOT supported** — no per-node applied state, no cost
calculation, no planning. A single node's stat effect exists upstream *only as
prose*, so a per-node state cannot be derived without inventing numbers.

### How the deltas are applied (`"full"`)

- **Stats** — the structured `statBonuses` only, added to the stage's block.
  Sparse semantics are preserved: a stat the hull lacks stays **absent**, not `0`.
  A bonus for a stat the stage does not state (Fusou, a battleship, gains `avi`
  when she becomes a BBV) *is* applied — the source explicitly grants it — from a
  zero base, and warns. The `retro.stats` keys other than `flat` are a hull
  **rebase**, not a bonus, and are **never** applied.
- **Skills** — `added` appends; `replaced` **removes the displaced skill and adds
  the new one**; `unknown` is not applied and warns. `ship.skillIds` is never
  mutated.
- **Equipment slots** — matched by the stable `slotIndex`, never by array
  position. Efficiency / mount / preload deltas are **additive and signed**
  (An Shan really does trade −0.55 slot-1 efficiency for +1 mount); types and
  default equipment are **replacements**. A delta naming a slot the stage lacks
  warns rather than crashing.
- **Hull → formation side** — a hull change updates `hullType` and then
  **re-derives** `formationSide` from the hull catalog (`hulls.json`, the game's
  own `team_type`). The old side is never carried over and the hull *code* is
  never used to infer a side. Without a catalog the side becomes `unsupported`
  and warns — it does not guess.
- **Armor** — carried through unchanged. The retrofit states no structured armor
  delta, and a label is never inferred.

### Coverage (measured by running it on all 877 ships, at max LB)

| | Count |
| --- | ---: |
| ships supporting `"full"` | 107 |
| ships where `"full"` is correctly rejected | 770 |
| full-retro states whose **stats** differ | 107 |
| … whose **skills** differ | 106 |
| … whose **equipment slots** differ | 107 |
| … whose **hull type** changes | 9 |
| … whose **formation side** changes | 0 |

The side lands on the same value for all 9 hull changes (`dd -> ddgv` is vanguard
either way). That is the **source's answer, not an assumption** — and `ddgv` is
*no ship's base hull*, so it could only come from `hulls.json`.

### The hull catalog

`data/generated/master/hulls.json` (26 hulls) is new, and exists for exactly one
reason: `formationSide` is a property of the **hull**, and a retrofit can change
the hull. Re-deriving the side needs a hull-keyed lookup, and the ship corpus
cannot provide one — `ddgv` is no ship's base hull. It carries `id`, `code`,
`typeName`, `formationSide` and provenance, all from the same `team_type` source
normalization already used. Five hulls (`torpedo_ship`, `cargo_ship`, …) have no
`team_type` and are honestly `unsupported`.

### Known limitations

- **No partial retrofit.** See above.
- **No cost or planning.** `requirements` / `stages[].items` are normalized but
  applied state does not spend them.
- **No level projection.** A stage is LB0..LB3 at **level 1**. Applied state does
  not know about level 100/120 — the growth formula is in no local source.
- **No equipment, augment, fleet-tech or skill effects** are layered in. Applied
  state is the ship's *own* state.
- **Efficiency is floating point.** Signed deltas are applied as stated; compare
  with a tolerance, not `===`.

## Ship Demand Profile v0

`src/ship-state/demand.ts` — `getShipDemandProfile(appliedState, ctx?)`. This is
the **demand** side of a future Equipment Fit Engine, the counterpart to the
[Equipment Stat Contribution Model](equipment-data-inventory.md#equipment-stat-contribution-model-v0)
(supply). The next slice matches supply × demand; this one does not.

**What it does.** Given an Applied Ship State, it returns a deterministic,
explainable profile — `{ shipId, name, hullType, formationSide, statDemands[],
roleHints[], warnings[], confidence }` — where each `statDemand` is
`{ stat, weight, reason[], source }`. `weight` is a comparable signal on `0..1`,
aggregated across sources and **capped at 1.0**, never `NaN`. Demands are sorted
by descending weight; a stat with no demand is omitted, not zeroed.

**What signals it uses (reliable data only):**

1. **Hull type** — broad, documented per-hull priorities (CV → AVI; BB → FP;
   DD → TRP/EVA/RLD; CL/CA/CB → FP/AA/HP; SS/SSV → TRP/OXY/RLD). Weights are
   coarse on purpose (high ≈ 0.8–0.9, medium ≈ 0.4–0.6) and are the documented,
   non-overfit part of the model.
2. **Formation side** — a small adjustment: `main` weights damage + HP, `vanguard`
   weights survival (EVA/HP/AA), `submarine` nudges TRP/OXY.
3. **Applied equipment slots** — a slot's equipment types imply demand (aircraft
   → AVI, torpedo → TRP, main gun → FP, AA → AA, depth charge → ASW, auxiliary →
   a small survival nudge). Presence-based, so several slots of one family cannot
   inflate a stat past the cap.
4. **Accepted skill effects** — an accepted **self** stat-buff (`inferredEffects`
   with `target.kind: "self"`) nudges that stat up by a small amount. A
   `fleet-all` / `fleet-hull` buff adds a `support-buffer` role hint and, unless
   the ship's own hull is a target and the caster is not excluded, contributes
   **no self demand**. `deferred-known` / `unclassified` clauses add **no** demand
   and are reported as warnings.

**Why it is heuristic.** Hull/side/slot priorities are a coarse, documented
opinion, not a game rule; `oxygen` demand is submarine-only; `crit_rate` /
`crit_damage` can be demanded by a skill effect but **no equipment stat supplies
them today** (flagged `stat-not-supplied-by-equipment`). Confidence is `high` for
a common hull with an applied stat block and slots, `medium` for partial
evidence, `low` for an unmapped hull (with `unsupported-hull-demand`), and
`unknown` when nothing can be said.

**Boundaries.** It reads **only** Applied Ship State — never the legacy
`baseStats` / `skillIds` / `equipmentSlots`. It does **not** score equipment,
model weapon DPS or aircraft performance, extract gear skills, or allocate
equipment to ships.

## Upstream but NOT normalized (9 facts)

Everything below already exists in a local file. None of it needs a new source.

| Fact | Coverage | Source | Shape | Priority |
| --- | ---: | --- | --- | --- |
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

One thing worth calling out:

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

**Done in this slice** — Applied Ship State v0: one coherent limit-break stage,
with or without the full retrofit, plus the source-backed hull catalog that lets
a hull change re-derive `formationSide`.

**Done previously** — retrofit effects as deltas (node graph with stages and
costs, stat bonuses, skill changes, slot changes); limit-break stages, per-stage
stats/slots/skills, oil cost, explicit basis metadata, safe stat accessors, armor
as an explicit code.

**High — an advisor is still not credible without these**

1. **Stat basis at a comparable level.** Stages give us LB0..LB3, but a ship is
   fought at level 100/120, not level 1. Either normalize Lycoris's precomputed
   `level100`/`level120` (85.7%) or the growth coefficients (MrLar, 100%).
2. **Variant link.** Required to reason about a ship and its alternate forms as
   one account entity. The edge still does not exist.
3. **Armor label mapping.** The code is explicit now; it still cannot be *reasoned*
   about until a source names the classes.
4. Already usable: **Applied Ship State v0**, **oil cost**, **per-stage slot
   efficiency**, **fleet-tech stat bonuses**, faction / class / hull /
   formationSide (needed by the deferred skill-target families in
   `docs/skill-data-audit.md`).

**Medium** — acquisition source, class tags, enhance values, build time,
server availability.

**Low** — voice, wiki url, drop maps, chibi/L2D, artist, stat caps, availability
history.

## Recommended next normalization slices

**None is implemented by this task.**

1. **Start Advisor v0 on top of `shipAtAppliedState()`** — *the next slice*, and
   **not** on the legacy top-level fields. Applied Ship State v0 is the safe
   input. Anything that scores a ship off `baseStats` + `equipmentSlots` is
   scoring a ship that does not exist.

2. **Normalize the max-level stat basis.**
   The stages compare ships at LB0..LB3; an advisor compares them at level 120.
   Lycoris's precomputed `level100`/`level120` is the honest path (85.7% coverage,
   community-derived — both facts must be recorded, not hidden).

3. **Normalize the variant link** (ShareCfg `ship_data_group`, 851 rows).
   We know a ship *is* a retrofit/META/μ variant; we still do not store *which ship
   it is a variant of*.

### Level projection is NOT possible from local sources

`npm run ships:audit` now measures this directly:

| | |
| --- | ---: |
| ships with growth coefficients (MrLar `stats[].scaling`) | 877 |
| ships with Fernando `growth` | 750 |
| ships where the two **agree exactly** | 750 |
| ships with precomputed lv100/120 (Lycoris — **values, not a formula**) | 752 |
| **a local source states the FORMULA** | **no** |

Stats that carry a growth coefficient: `hp fp trp aa avi rld hit eva asw`.
Stats that carry **none** (they do not scale with level): `spd luck armor range`.

The coefficients are corroborated by two independent sources. What is missing is
the *expression* that consumes them — the divisor, the level offset, the rounding,
and where limit break sits in it. The game's own `attrs_growth` table would be
raw-EN `ship_data_statistics.json`, and in this repository **that file is a 2-byte
stub**. Fitting a curve through Lycoris's two precomputed levels until it agreed
would be reverse-engineering a game rule, and a plausible-but-wrong formula is
worse than none: it yields confident, precise, wrong numbers that every downstream
score silently inherits.

Consequently **Advisor v0 does not project stats to a level**. It scores stats
from the selected limit-break stage, uses level only as a separate readiness
signal, and warns `level-stat-projection-unavailable`. To enable projection,
source the formula and record it in `src/normalization/level-formula.ts` — every
consumer reads that one module.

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
  **`shipAtAppliedState()`** — or `limitBreakStages` / `shipAtStage()` — and never
  score off `baseStats` + `equipmentSlots`.
- **Applied Ship State v0 supports no/full retrofit only.** Partial retrofit node
  state is not supported, and will not be until a node's stat effect exists as
  something other than prose. Applied state is also a level-1 view: it fixes the
  BASIS, not the LEVEL, and layers in no equipment, augment or fleet-tech effects.
- **Retrofit effects are normalized as DELTAS and are not applied.** `baseStats`,
  `limitBreakStages`, `skillIds` and `equipmentSlots` stay pre-retrofit, and
  `basis.retrofitApplied` is a literal `false`. Per-stage stat effects remain
  prose-only, `coins` on a multi-stage node is ambiguous in the source, and the
  non-`flat` `retro.stats` keys are a hull **rebase**, not a bonus.
- **Lycoris and Fernando are community/wiki-derived** and cover ~85% of the
  roster. MrLar is the only source at 100%. Anything sourced from the former two
  inherits both a provenance downgrade and a coverage hole, and normalization
  must record which.
- **Prose is not data.** `obtainedFrom` ("Light ship Construction", "Medal Shop")
  is a label, not a rule. It is fine for display and not fine for logic.
- The **audit** reads local files only, writes nothing, and never opens `.local/`
  or any account file.
