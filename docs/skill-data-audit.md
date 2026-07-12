# Skill data audit

Measurement only. This document records **what skill data this repository
actually holds**, so that a future effect model, role classifier or scorer is
built on facts rather than on hope. It proposes no production schema, assigns no
roles, and scores nothing.

Regenerate every number with:

```
npm run skills:audit
```

The audit reads local files only (no network), writes nothing, and never touches
generated master data or personal account data.

## Headline finding

**No local source carries structured skill effects.**

The game's real effect tables — `buffCfg.json` and `skillCfg.json` — are present
in the upstream checkout but are **2-byte empty stubs** (`{}`). The actual buff
and skill effect definitions live in `EN/GameCfg/`, which is deliberately
excluded from the sparse checkout (~180 MB, see `src/data-sources/config.ts`).

What we do have is:

- **magnitudes**, fully structured and per-level (`values`), and
- **meaning**, available *only* as localized prose (`description`).

A skill says *"Increases the FP of all DDs in your fleet by `$1`"* with
`values[0] = ["5.0%", … , "15.0%"]`. The **numbers are data**; the fact that the
affected stat is FP, the target is DDs, and the scope is the same fleet exists
nowhere except in that English sentence. Every downstream ambition — roles,
synergy, scoring — depends on the half we do not have structurally.

## Data sources inspected

| Source | Records | Carries effects? |
| --- | ---: | --- |
| `data/generated/master/skills.json` | 3,103 | magnitudes only |
| `data/generated/master/ships.json` | 877 | ship → `skillIds` |
| `external/mrlar-azur-lane-data/data/skills.json` | 2,781 | no — desc/name/type/max/icon/values |
| `.../azur-lane-tools-data/EN/ShareCfg/skill_data_template.json` | 3,018 | no — `desc`, `desc_add`, `type`, `max_level` |
| `.../EN/ShareCfg/skill_data_display.json` | 4,018 | no — `id` + `name` only |
| `.../EN/ShareCfg/skill_benefit_template.json` | 413 | no — 44 OpSi skills; `effect` is an opaque id |
| **`.../EN/buffCfg.json`** | **0** | **empty stub — where effects would live** |
| **`.../EN/skillCfg.json`** | **0** | **empty stub — where effects would live** |
| `external/fernando-azur-lane/skill.json` | 2,134 | no — magnitudes baked into the prose |

The raw EN `skill_data_template` record has exactly ten fields: `desc`,
`desc_add`, `desc_get`, `desc_get_add`, `id`, `max_level`, `name`,
`system_transform`, `type`, `world_death_mark`. None of them is an effect.

`skill_benefit_template` is the one table that *looks* structured
(`{skill_id, lv, effect: [4171], limit: []}`), but it covers only **44** distinct
skills (Operation Siren upgrades) and its `effect` array holds opaque ids into a
table we do not have. It is a dead end for general extraction.

## Coverage

| Measure | Count |
| --- | ---: |
| Normalized skills | 3,103 |
| Ships | 877 |
| Ships with ≥ 1 skill | 877 (100%) |
| Ships with 0 skills | 0 |
| Ship → skill references | 2,285 |
| **Unresolved skill references** | **0** |
| Skills used by ≥ 1 ship | 1,801 |
| Orphan skills (no ship) | 1,302 |
| Skills shared by > 1 ship | 143 |

The ship↔skill join is **completely sound**: every ship has skills, and every one
of the 2,285 references resolves. The 1,302 orphans are equipment, enemy and
world skills that no player ship carries — a future model should work from the
**1,801 ship-attached skills**, not all 3,103.

### Skill type — the only structured semantic field

| `type` | Count |
| --- | ---: |
| `offensive` (1) | 1,563 |
| `support` (3) | 727 |
| `defensive` (2) | 419 |
| `equip` (0) | 394 |

Four coarse buckets. Useful as a prior, far too blunt to be a role.

## Structured fields on the normalized record

| Tier | Field | Present | % | Note |
| --- | --- | ---: | ---: | --- |
| A | `id` | 3,103 | 100% | canonical id; the ship join key |
| A | `type` | 3,103 | 100% | the only structured classifier — 4 values |
| A | `maxLevel` | 3,103 | 100% | indexes every `values` slot |
| A | `values` | 1,784 | 57.5% | per-parameter, per-level **magnitudes** |
| A | `opsiValues` | 33 | 1.1% | OpSi magnitudes, same shape |
| A | `name` | 3,102 | 100% | display only |
| A | `iconRef` | 2,764 | 89.1% | display only |
| C | `description` | 3,071 | 99% | **all semantics live only here** |
| C | `opsiDescription` | 98 | 3.2% | OpSi variant prose |

## Magnitudes: structured, but semantically unbound

| Measure | Count |
| --- | ---: |
| Skills with `values[]` | 1,784 |
| Skills with `$N` placeholders | 1,798 |
| Placeholders == value slots | 1,737 |
| Placeholders != value slots | 61 |
| **Every value slot has exactly `maxLevel` entries** | **1,784 (zero exceptions)** |
| Skills with ≥ 3 value slots | 574 |
| Most value slots on one skill | 7 |

`values[i]` is the substitution table for `$(i+1)` in the description, and holds
exactly one entry per skill level — verified across all 1,784 skills with **no
exceptions**. So *level scaling of magnitude* is a solved, tier-A problem.

**But `values` is a text-substitution table, not an effect table.** Its 39,916
tokens break down as:

| Token shape | Count | Meaning |
| --- | ---: | --- |
| `12.0%` | 29,003 | a real percentage magnitude |
| `40` | 1,261 | a real scalar |
| `Lv.3` | 7,710 | a **barrage/skill level reference**, not a magnitude |
| prose | 286 | **raw sentence fragments** inside a value slot |
| `3.5s` | 0 | durations are never a value token — they sit in the prose |

The prose tail is the killer: value slots legitimately contain strings like
`"and Crit Rate by $5%"`, `"(Power++)"` and annotation braces. Any model that
assumes `values[i][level]` is a number will be wrong for a real, non-trivial
minority of skills. **Durations are not in `values` at all.**

The 61 placeholder/slot mismatches are a second concrete hazard: the positional
`$N` ↔ `values[N-1]` mapping is *usually* sound but not universally so, and must
be validated per skill rather than assumed.

## Coverage by effect family

Every semantic family below was measured by matching the **description prose** of
the 1,801 ship-attached skills. That is precisely why they are all **tier C**: a
regex over English is not a structured field. These counts show how much meaning
is locked in text, not how much is extractable reliably.

| Family | Text matches | % of ship skills | Tier | Supporting structure |
| --- | ---: | ---: | :-: | --- |
| stat-buff | 1,098 | 61.0% | C | magnitude in `values`; stat/target in prose |
| damage | 1,139 | 63.2% | C | none |
| barrage | 504 | 28.0% | C | `Lv.N` value tokens hint at it; no barrage id |
| duration | 521 | 28.9% | C | **not in `values`** — prose only |
| fleet-restriction | 496 | 27.5% | C | none |
| cooldown | 452 | 25.1% | C | prose only |
| stat-debuff | 442 | 24.5% | C | magnitude in `values`; rest in prose |
| probability | 387 | 21.5% | C | magnitude in `values`; binding in prose |
| damage-reduction | 367 | 20.4% | C | none |
| heal | 218 | 12.1% | C | none |
| torpedo | 215 | 11.9% | C | none |
| faction-restriction | 214 | 11.9% | C | ship `faction` is tier A; the *link* is prose |
| airstrike-support | 195 | 10.8% | C | none |
| reload-change | 176 | 9.8% | C | none |
| hull-restriction | 164 | 9.1% | C | ship `hullType` is tier A; the *link* is prose |
| summon | 125 | 6.9% | C | none |
| shield | 79 | 4.4% | C | none |

Stat tokens in prose: `FP` 416, `HP` 319, `EVA` 236, `AA` 215, `TRP` 211, `ACC`
160, `RLD` 156, `AVI` 127, `SPD` 105, `ASW` 23.

**How brittle prose matching is, demonstrated on itself:** the first draft of
this audit matched `/\bdamage\b/` and found **50** skills. The game writes
`DMG`, not "damage" — the real figure is **1,139**. A 23× error from one missed
synonym, in the single most common effect family. That is the level of
fragility any tier-C extractor inherits.

### Tier summary

- **Tier A (directly structured):** skill identity, `type`, `maxLevel`,
  per-level magnitudes, icon. Also the ship↔skill join (2,285 refs, 0 unresolved)
  and ship-side facts a restriction could bind *to* (`hullType`, `faction`,
  `formationSide`).
- **Tier B (derivable through stable relationships):** magnitude-at-level
  (`values[i][level]`, exact); parameter arity (`$N` ↔ slot count, with 61 known
  exceptions); variant grouping by identical description (91 descriptions shared
  across skill ids) or name (160 names shared).
- **Tier C (text parsing required):** affected stat, target, scope, trigger,
  duration, cooldown, probability binding, and **every effect family above**.
- **Tier D (unavailable):** the game's own effect/buff definitions, barrage ids,
  the semantics behind `skill_benefit_template.effect`, and any authoritative
  mapping from a skill to a machine-readable effect.

## One skill, several effects

Multi-effect skills are common and are **not segmented anywhere**. 574 skills
carry ≥ 3 independent parameters (max 7). A real example:

> **Power Break** (4 value slots) — *"If in the same fleet as Vert or Green Heart,
> increases own damage dealt by `$1` and damage taken by `$2`. Otherwise,
> decreases own damage taken by `$3` and damage dealt by `$4`."*

Four magnitudes, two mutually exclusive branches, a **conditional on a named
ship**, and both a buff and a debuff in each branch. Nothing in the data marks
where one effect ends and the next begins. Effect *segmentation* is text work.

## Levels, variants and special forms

- **Levels change values, never meaning.** Every value slot has exactly
  `maxLevel` entries; the sentence is constant across levels. Tier A.
- **Variants share text, not a template id.** 160 names and 91 descriptions are
  reused across distinct skill ids. Grouping variants is possible by string
  equality (tier B), but there is **no template or effect identity field** to
  join on.
- **Skill reuse across ships is real:** 143 skills are carried by more than one
  ship, so an effect model keyed by skill id is shared correctly by construction.
- **META (62 ships → 225 skills), retrofit (107 → 141) and augment-carrying
  (224 → 479) ships need no separate treatment for *extraction*.** Their skills
  are ordinary skill records reached through the same `skillIds` join. They only
  matter later, for *attribution* — deciding which skills a ship actually has in
  a given form is a modelling question, not a data-availability one.

## Concrete blockers

1. **The effect tables are not in the repository.** `buffCfg`/`skillCfg` are
   empty stubs; `GameCfg` is excluded from the sparse checkout. Without them,
   trigger/target/stat can only be recovered from English prose.
2. **`values` is not a clean number table.** 7,710 tokens are `Lv.N` references
   and 286 are prose fragments. Durations are absent from it entirely.
3. **61 skills** have a `$N` count that disagrees with their slot count.
4. **No effect segmentation.** 574 skills bundle ≥ 3 parameters with no marker
   for where one effect ends.
5. **Prose is annotated, not plain.** MrLar descriptions embed `{claim|corrective
   note}` braces that any parser must strip without losing the claim.
6. **No barrage identity.** `Lv.N` tokens reference barrages we cannot resolve.

## Role feasibility

Assessed against structured data only — no tier lists, no opinion.

| Role | Verdict | Why |
| --- | --- | --- |
| `damage-focused` | **partially derivable** | `type = offensive` (1,563 skills) is a genuine structured prior, but too coarse to separate a barrage from a self-buff. |
| `healer` | **text parsing required** | 218 skills mention healing; nothing structured marks it. |
| `shielder` | **text parsing required** | 79 skills; text only. |
| `buffer` | **partially derivable** | `type = support` (727) is a real prior; *which stat, whose* is prose. |
| `debuffer` | **text parsing required** | 442 by text; `type` does not distinguish it from buffing. |
| `tank-support` | **text parsing required** | damage-reduction is a prose concept (356). |
| `anti-air-support` | **text parsing required** | 215 mention `AA`, in prose. |
| `carrier-support` | **text parsing required** | 195 mention airstrikes; the "which hulls" link is prose. |
| `battleship-support` | **text parsing required** | as above. |
| `torpedo-support` | **text parsing required** | 215 by text. |
| `faction-buffer` | **partially derivable** | the *ship's* faction is tier A; that a skill buffs a faction is prose (214). |
| `summoner` | **text parsing required** | 125 by text; no summon id. |

**No role is reliably derivable from structured data alone.** `type` supports a
coarse offensive/support/defensive prior and nothing finer. Everything a fleet
optimiser would actually want — *who* is buffed, *which* stat, *when* — is tier C.

## Recommended first production slice

Do **not** start with an effect model. Start with the part that is tier A and
already exact, and make the tier-C boundary explicit rather than hidden:

1. **Normalize the magnitude table.** Bind `$N` → `values[N-1]` → per-level
   value, with the 61 mismatches recorded as explicit warnings rather than
   silently coerced. Classify each token as `percent | scalar | levelRef | prose`
   and refuse to treat `levelRef`/`prose` as a number. This is entirely tier
   A/B, carries provenance, and is independently useful (it lets the UI show a
   skill's real value at a chosen level).
2. **Expose `type` as the coarse structured prior it is** — and label it as
   coarse, not as a role.
3. **Only then** consider a *conservative, high-precision* text extractor for a
   narrow family (e.g. `stat-buff`: 1,098 skills, the largest and most
   templated), gated behind an explicit `confidence` field and a
   `source: "description-text"` provenance marker so it can never be mistaken
   for structured data.

Anything that claims a ship's *role* today would be inventing structure the data
does not have. Scoring and synergy must wait for step 3 to prove itself.
