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
| A | `values` | 1,784 | 57.5% | per-parameter, per-level **magnitudes** (raw) |
| A | `parameters` | 1,784 | 57.5% | **`$N` bound to `values[N-1]`, tokens classified** |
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

## The normalized parameter layer

**Implemented.** `Skill.parameters` binds each description placeholder `$N` to
its structured value slot `values[N-1]` and classifies every token, for every
level. It is **parameter normalization, not effect extraction**: it answers
*"what is the value of `$1` at level 7?"* and nothing else. It does **not**
identify effects, stats, targets, triggers, durations or roles — none of which
exist in structured form (see the tier tables above).

`values` is preserved verbatim and is never replaced.

### Shape

```jsonc
{
  "index": 4,             // 1-based: index 4 is values[3] is "$4"
  "placeholder": "$4",
  "referenced": true,     // does the canonical description actually mention it?
  "levels": [
    { "level": 3, "raw": "Lv.3", "kind": "level-reference",
      "numericValue": null, "referencedLevel": 3 }
  ]
}
```

The **slot is the ground truth**, not the prose: one parameter per value slot,
in slot order. A slot the description never mentions is kept and marked
`referenced: false` (55 such slots). A placeholder with no slot behind it cannot
become a parameter — there is no data for it — so it becomes a warning instead.

### Binding rules

- `$N` binds to `values[N-1]`, always. **Order in the prose is irrelevant**: a
  description that mentions `$2` before `$1` still binds `$2` to slot 2.
- A **repeated** placeholder is one parameter, not two. 287 skills repeat one.
- Placeholder sets are **not assumed contiguous**. 8 skills use `$1` and `$3`
  with no `$2`; slot 2 is preserved, unreferenced, and does not shift.
- Multi-digit indices (`$12`) are parsed as one index. None occur today, but the
  syntax permits them and a future sync must not read `$12` as `$1`.

### Token classification

Strict, deterministic, whole-token. A token is a number **only** when the entire
token is one, after trimming surrounding whitespace.

| Kind | Accepts | Example | Numeric? |
| --- | --- | --- | :-: |
| `percent` | `^[+-]?\d+(\.\d+)?%$` | `12.5%`, `-5%` | yes |
| `scalar` | `^[+-]?\d+(\.\d+)?$` | `40`, `-3`, `1.5` | yes |
| `level-reference` | `^Lv\.?\s?\d+$` | `Lv.3` | **no** |
| `prose` | anything else | `" and Crit Rate by 3.0%"` | no |
| `empty` | `""` | `""` | no |

Three deliberate consequences:

- **`Lv.3` is not a magnitude.** Its level is exposed as `referencedLevel: 3`,
  in a *separate field* from `numericValue`, so a barrage level can never be
  summed or compared as if it were a number of points.
- **Prose is never mined for an embedded number.** `" and Crit Rate by 3.0%"`
  stays prose with `numericValue: null`. Extracting the `3.0` would invent a
  magnitude the data does not assert.
- **A number with trailing punctuation is prose.** Skill 10890 (*The Unyielding
  Jintsuu*) has the literal token `"6.6%. "` — sentence punctuation bleeding
  into the slot. Trimming it would be text surgery, so it is classified as prose
  and reported as a mixed-kind parameter rather than silently coerced.

`empty` is not defensive padding: **58 real tokens are empty strings**, in slots
whose text only appears above a certain level.

### Numeric representation

**A percent is stored as written: `"12.5%"` → `12.5`, never `0.125`.** The `kind`
carries the unit, so nothing is scaled and nothing is lost. `numericValue` is
populated **only** for `percent` and `scalar`, and is `null` for every other kind
— verified across all 38,260 tokens, with **zero parse failures**.

### Coverage

| Measure | Count |
| --- | ---: |
| Skills with parameters | 1,784 |
| Parameter slots | 3,826 |
| Level tokens | 38,260 |
| — `percent` | 29,003 |
| — `level-reference` | 7,710 |
| — `scalar` | 1,261 |
| — `prose` | 228 |
| — `empty` | 58 |
| Referenced slots | 3,771 |
| Unreferenced slots (kept) | 55 |
| Mixed-kind slots | 9 |
| **Numeric parse failures** | **0** |

### Mismatch handling

Nothing is repaired and nothing disappears. Every irregularity becomes an
explicit normalization warning on the skill record:

| Warning | Count |
| --- | ---: |
| `value slot $N is not referenced by the description` | 55 |
| `description references $N but the skill has no structured values` | 40 |
| `parameter $N changes token kind across levels (empty, prose)` | 7 |
| `parameter $N changes token kind across levels (percent, prose)` | 1 |
| `parameter $N changes token kind across levels (percent, scalar)` | 1 |

The audit's headline mismatch population is **unchanged and still measurable**:
61 skills whose distinct-placeholder count disagrees with their slot count —
30 that reference `$N` with no values at all, and 31 with fewer placeholders
than slots. A further 16 skills carry values but reference no placeholder.
No skill has *more* placeholders than slots.

Only genuine structural corruption fails normalization; these known source
irregularities warn and keep generating.

### What this layer explicitly does not do

It assigns no meaning. A parameter knows its index, its placeholder, whether the
prose references it, and its raw token, kind and (where unambiguous) number at
each level. It does **not** know which stat a value applies to, whom it targets,
when it triggers, how long it lasts, or what role the ship plays. Those remain
tier C, recoverable only from prose.

## Inferred effects: stat buffs

**Implemented, and text-derived.** `Skill.inferredEffects` carries effects read
out of the **English description prose**. This is the first — and so far only —
place in the pipeline that *infers* anything.

> **These are not structured game data.** No local source carries structured
> skill effects at all, so the only way to know that `$1` is a firepower buff is
> to read the sentence. Every record says so: `source: "description-text"`,
> `confidence: "high"`.
>
> **Coverage is intentionally incomplete.** The extractor rejects rather than
> guesses. **The absence of an inferred effect does not mean the skill has no
> buff** — it means the extractor was not confident.

ONE effect family is extracted — `stat-buff` — for exactly **three recipients**:

| Target kind | Meaning |
| --- | --- |
| `self` | the ship carrying the skill |
| `fleet-all` | every ship in the player's fleet |
| `fleet-hull` | every ship of the named hull types in the player's fleet |

Everything else — faction, formation side, named ship, ship class, ambiguous
hull collective ("Cruisers"), enemy, random/nearby ally — is **recognized,
counted, and deliberately not emitted**. It is recorded in the
[extraction coverage ledger](#extraction-coverage-ledger), not discarded.

### Shape

```jsonc
{
  "family": "stat-buff",
  "target": {                       // a machine-readable recipient, not a sentence
    "kind": "fleet-hull",
    "hullTypes": ["cl", "dd"],      // canonical codes, sorted: a SET, not a list
    "selfInclusion": "unresolved"   // see below
  },
  "stat": "fp",                     // canonical code
  "parameterIndex": 1,              // -> Skill.parameters[].index
  "conditionality": "unresolved",   // activation is NOT understood
  "confidence": "high",
  "source": "description-text",
  "evidence": "Increases the FP of all DDs in your fleet by $1"
}
```

Display text is **never** stored as identity: `DDs` and `Destroyers` both
normalize to `dd`, and a hull target is a sorted **set**, so "CLs and DDs" and
"DDs and CLs" produce the identical target.

### Self-inclusion is unresolved

Does "increases the FP of all DDs in your fleet" include the caster, if she is a
DD? **The prose does not say**, and the game's behaviour is not something a
description can be made to assert. So `selfInclusion` is `unresolved` unless the
text says *other* outright — which happens exactly once in the corpus:

```text
802030   "increases your OTHER CLs' AA by $2"     -> selfInclusion: "excluded"
```

Never read `unresolved` as "included". It means **not known**.

### Activation is unresolved, and says so

An extracted effect proves exactly three things: a stat goes **up**, the target
is **this ship**, and the magnitude is `parameters[parameterIndex]`. It proves
**nothing** about *when* the buff applies — trigger, probability, duration,
cooldown and uptime are all still locked in the prose and are interpreted
nowhere.

`conditionality: "unresolved"` makes that a **positive assertion** rather than an
absence a consumer could misread. Without it, these two skills would be
structurally identical:

```text
"Increases this ship's FP by $1."                                   <- looks permanent
"Every 20s: 15% chance to increase this ship's FP by $1 for 5s."    <- tiny uptime
```

Both would simply *lack* trigger fields. The field says outright: **do not assume
this buff is unconditional or permanent.** It is a single-member enum on purpose;
a future task that genuinely resolves activation would add members.

**The magnitude is never stored on the effect and never parsed from text.**
`parameterIndex` points at an existing normalized parameter, so the value at a
given level is resolved through the structured layer and can never drift from it.

### Supported grammar

```text
increase[s|d] <SELF> <STAT>[, <STAT>, and <STAT>] by $N
```

- **`<SELF>` must be stated outright**: only `this ship's` and bare `own`. A self
  target is **never** inferred from the absence of another target.
- **Anaphoric possessives are refused.** `its own`, `her own`, `his own` and bare
  `its` are all rejected as `target-ambiguous`. Resolving which noun a pronoun
  points at is a general NLP problem this layer will not take on — and the corpus
  shows the risk is real, not theoretical: **every** occurrence of `its own` /
  `her own` belongs to a **summon** or an annotation, never to the ship:

  ```text
  111070  "the alien plant friend ... attacks enemies using ITS OWN equipment"
  801810  "the Bloody Shadow acts independently and attacks using ITS OWN weapons"
  14950   "{...|The game incorrectly states she reduces HER OWN SPD.}"
  ```

  Refusing them costs nothing: they licensed **zero** accepted effects.
- **A stat list sharing one placeholder is deterministic** and is the only
  multi-stat form that occurs: `"increases this ship's FP, AA, and RLD by $1"`
  yields three effects, each bound to `$1`.
- **The ambiguous form `"FP and TRP by $1 and $2"` is rejected on principle.**
  It occurs **zero** times in current data; the rule exists so it can never
  start being silently mis-bound after a future sync.
- A repeated placeholder produces one effect, not two.
- MrLar `{game claim|corrective note}` annotations are flattened to the claim
  before matching, so a clause can never be read across an editorial note. This
  is the only text surgery performed, which is why `evidence` is a stable span of
  the flattened text.

### Canonical stat vocabulary

Codes follow the project's existing convention (the keys of `ship.baseStats`),
which is why accuracy is **`hit`**, not `acc`.

| Code | Accepted phrases |
| --- | --- |
| `fp` | FP, Firepower |
| `trp` | TRP, Torpedo |
| `avi` | AVI, Aviation |
| `aa` | AA, Anti-Air |
| `rld` | RLD, Reload |
| `eva` | EVA, Evasion, Evasion Rate |
| `hit` | ACC, Accuracy, Hit |
| `asw` | ASW, Anti-Submarine Warfare |
| `spd` | SPD, Speed |
| `hp` | HP, Health |
| `crit_rate` | Crit Rate, Critical Rate |
| `crit_damage` | Crit DMG, Crit Damage, Critical Damage |

`crit_rate` and `crit_damage` have **no `baseStats` counterpart** — they are real,
frequently buffed quantities in the prose but are not ship base stats. A consumer
must not assume every code resolves against a ship's base stats.

**Deliberately refused**, however common: `damage` / `DMG` / `DMG dealt` (the
most frequent self-buff phrase after the real stats, 76 clauses),
`damage taken`, `offense`, `performance`, `combat effectiveness`, `efficiency`.
These are outcomes, not ship attributes; mapping `DMG dealt` to `fp` would be an
invention.

Weapon-**qualified** stats are also refused: `Main Gun Crit Rate`,
`torpedo Crit DMG`, `AA Gun Efficiency`. The concept is recognized but the scope
is not modelled, so they are rejected as `unsupported-pattern` rather than
flattened into an unscoped buff.

### Acceptance rules

An effect is emitted only when **all** hold: the direction is `increase`; the
clause is a `prefix` clause (`increase <phrase> by $N`); the recipient is
explicitly one of `self` / `fleet-all` / `fleet-hull`; every token in the stat
phrase resolves to a canonical code; the clause contains an explicit `$N`; that
parameter exists, is referenced, and **every one of its levels** is `percent` or
`scalar`; the binding is unambiguous; and no negation applies.

A group recipient must name the **player's** ships. Bare `the fleet` is rejected
— it does not say whose.

### Coverage

**Clauses and stat bindings are different units and never share a counter.** One
clause can carry several bindings — `"increases this ship's FP, TRP, and RLD by
$2"` is **1 clause** and **3 bindings**.

| CLAUSE unit — one `increase … by $N` span | Count |
| --- | ---: |
| Candidate clauses | 1,878 |
| — accepted | 922 |
| — rejected | 956 |

| STAT-BINDING unit — one `(stat, parameter)` pair | Count |
| --- | ---: |
| Candidate stat bindings | 2,726 |
| — accepted | 1,440 |
| — rejected | 1,286 |
| — duplicates suppressed | 16 |
| **Accepted effects** (1,440 − 16) | **1,424** |
| Effects per accepted clause | 1.54 |

| Accepted effects by target kind | Count |
| --- | ---: |
| `self` | 1,373 |
| `fleet-hull` | 34 |
| `fleet-all` | 17 |

| Coverage | Count |
| --- | ---: |
| Accepted skills | 784 |
| Accepted ship-attached skills | 611 (**33.9%** of ship skills) |
| Bound parameter is `percent` | 1,412 |
| Bound parameter is `scalar` | 12 |

Everything reconciles: `922 + 956 = 1,878` clauses; `1,440 + 1,286 = 2,726`
bindings; `1,440 − 16 = 1,424` effects.

`fleet-hull` effects by canonical hull: `dd` 22 · `cvl` 8 · `cl` 7 · `cv` 7 ·
`bb` 1 · `bbv` 1 · `bc` 1.

Accepted **self** effects by owner phrase: `this ship's` **1,317**,
`this boat's` **38**, `this unit's` **16**, `own` **2**. No anaphoric pronoun and
no pointing demonstrative licenses an effect — see
[self-reference aliases](#self-reference-aliases).

## Self-reference aliases

`this ship's` is not the only way the game names the skill owner. Two more
markers do, and until now both were deferred:

| Marker | Candidate clauses | Verdict |
| --- | ---: | --- |
| `this ship's` | (the original) | **safe-self** |
| `own` | (the original) | **safe-self** |
| `this boat's` | 55 | **safe-self** — accepted |
| `this unit's` | 14 | **safe-self** — accepted |
| `that ship's` | 14 | **not-self** — rejected |
| `that boat's` | 1 | **not-self** — rejected |
| `those ship's` | 1 | **not-self** — rejected |
| `this barrage's` | 1 | **not-self** — rejected |

**An alias is extra grammar for `self`, not a new target.** Every effect it
licenses is `target: { kind: "self" }`, byte-identical in shape to a
`this ship's` effect. No `self-alias` target kind exists, and none was created.

### Why `this boat's` and `this unit's` are the skill owner

Neither was assumed. Both were proven against the corpus:

- **`boat`** — all 64 skills that say `this boat's` are carried **only by
  submarines**: 55 `ss` and 3 `ssv` owners, and no other hull says it at all.
  The prose corefers it with `her` — *"increases **this boat's** torpedo DMG
  dealt by `$1` and increases **her** DMG dealt against CVs"* (1011390) — and
  1012470 says *"if there are any **other** Gato-class submarines in the same
  fleet"*, which only parses if this boat is one of them.
- **`unit`** — the Date A Live collaboration ships (115xxx). Same coreference:
  *"Every 2 times **this unit** fires **her** Main Guns"* (115010), *"when **this
  unit** takes DMG that would incapacitate **her**"* (115060). Every summon in
  those skills is named outright (Camael, Megiddo, Zadkiel, Metatron) and is
  **never** called "this unit".

### The demonstrative is half the rule

`boat's` alone is **not** self. Only `this boat's` is. The corpus settles it:

```text
151580   "increases your SSs' and SSVs' Crit Rate by $1; if the SS or SSV is
          from the Sakura Empire, also increases THAT BOAT'S TRP by $2"
                                            -> a fleet member, not the caster
106430   "When a ship in your Main Fleet readies a Salvo: increases
          THAT SHIP'S DMG dealt by $1"      -> an ally, not the caster
1090480  "If there are OTHER Iron Blood ships in the same fleet: increases
          THOSE SHIP'S FP, TRP, EVA, ACC, and AA by $7"   -> other ships
```

`this` points at the ship the sentence is about; `that` / `those` point at
somebody the sentence just mentioned. The latter are rejected as
`anaphoric-pronoun`, and the previous pronoun rule is untouched: `its own`,
`her own`, `his own`, `their own` remain refused, and there is still **no general
pronoun resolution and no guessing**.

### Rejected alias grammar

The **noun** must be proven too, not merely follow `this`:

- `this barrage's torpedoes` (12470) — same demonstrative, but a barrage is not
  the ship. Deferred as **`unsupported-self-alias`**.
- `the boat's` / `the ship's` / `the unit's` — no demonstrative at all; these
  never say *which*.
- `this vessel's`, `this submarine's`, `this shipgirl's`, `this character's` —
  plausible, and **absent from the corpus entirely**. They are not accepted.
  This is what `unsupported-self-alias` is for: if a future sync introduces one,
  it surfaces **by name** rather than dissolving into `unclassified`, and can
  then be proven or refused on its own evidence.

### Self baseline delta

| | Before | After |
| --- | ---: | ---: |
| self effects | 1,319 | **1,373** |
| accepted clauses | 891 | 922 |
| deferred-known | 897 | 864 |
| unclassified | 90 | 92 |
| `fleet-all` effects | 17 | **17** (unchanged) |
| `fleet-hull` effects | 34 | **34** (unchanged) |

The delta is **+54, and every one of those 54 effects comes from an alias
clause** — the audit asserts `self == 1319 + aliasEffects` exactly. A self count
that moved for any other reason would not be a coverage win; it would be an
unnoticed bug, and that assertion is what tells the two apart. 1,319 remains a
hard regression **floor**.

Of the 69 alias candidate clauses: **31 accepted** (54 effects, 1 duplicate
suppressed), **36 deferred** (25 `non-stat-phrase`, 10 `weapon-scoped-target`,
1 `multi-binding`), **2 unclassified**.

### Limitations

- Recognizing the alias fixes the **recipient** only. `Increases this boat's
  torpedo DMG dealt by $1` is now correctly *self-targeted* — and still deferred,
  because "torpedo DMG dealt" is a weapon-scoped non-stat. 36 alias clauses are
  in exactly that position.
- Two alias clauses are **unclassified**, and deliberately so:
  - `Increases this boat's surface combat duration by $1` (1090150) — a genuine
    unknown quantity.
  - `Increases this boat's TRP stat by $1` (110080) — plainly a TRP buff, but the
    trailing word `stat` is a **stat-vocabulary** gap, not an alias gap. Fixing it
    would move the self count for a reason unrelated to aliases, which this task
    forbids. It stays visible in the ledger as a known follow-up.
- Accepting the aliases also corrected **7 clauses previously misfiled as
  `enemy`-targeted** (`enemy` 56 → 49). `Increases this boat's DMG dealt to enemy
  DDs by $1` was being read as an *enemy recipient* only because the self marker
  went unrecognized; the recipient is the boat, and "enemy" is a damage scope.

## Extraction coverage ledger

`data/generated/master/reports/skill-effect-coverage.json`, regenerated by
`npm run data:sync`.

The extractor rejects rather than guesses. The danger of that policy is not that
coverage is low — it is that **a rejection looks exactly like an absence**. Once
the effect list is the only artifact, a clause the extractor silently failed to
match and a clause it consciously declined to model are indistinguishable, and a
coverage gap becomes an *invisible* coverage gap.

So **rejected is not forgotten**. Every stat-buff candidate clause in the corpus
lands in exactly one disposition:

| Disposition | Meaning | Count |
| --- | --- | ---: |
| `accepted` | an inferred effect was emitted | 922 |
| `deferred-known` | a recognized target/effect family, deliberately not emitted | 864 |
| `unclassified` | could not be reliably categorized | 92 |
| **total** | **= candidate clauses** | **1,878** |

`922 + 864 + 92 = 1,878`. That identity is the point: a candidate phrase cannot
drop out unnoticed.

**The candidate universe** is every `increase … by $N` span in a description.
Decreases, chances, durations, barrages and heals also bind `$N` but are *not*
stat buffs, and are out of the ledger by definition — stated here rather than
left implicit.

> ### This ledger measures STAT-BUFF CANDIDATE coverage, not skill coverage
>
> **It is not a measure of how much of a skill we understand.** "100% of
> candidate clauses accounted for" means *every `increase … by $N` phrase has a
> disposition* — nothing more.
>
> A skill can be fully accounted for by this ledger and still be almost entirely
> un-modelled. Everything below is **outside the candidate universe** and is
> therefore neither accepted, deferred, nor unclassified — it is simply **not
> counted at all**:
>
> - debuffs and any `decrease` / `reduce` clause,
> - triggers, probabilities, durations, cooldowns, stacking and uptime
>   (every emitted effect still carries `conditionality: "unresolved"`),
> - barrages, airstrikes, summons, heals, shields, damage modifiers,
> - anything a skill does that is not phrased as an increase bound to a `$N`.
>
> Reading `reconciles: true` as "skill semantics are covered" would be exactly
> the misreading this document exists to prevent. The ledger's claim is narrow
> and precise: **within stat-buff candidates, nothing disappears silently.**

### Deferred-known families

Each deferred clause records **evidence, skill id, family, target family,
rejection reason, and a recommended future extractor** — so a later phase
inherits a work list rather than a mystery.

| Family | Count | Real example |
| --- | ---: | --- |
| `non-stat-phrase` | 223 | `increase your fleet's DMG dealt by $3` |
| `chained-binding` | 126 | `… AA by $2` **`and RLD by $1`** |
| `anaphoric-pronoun` | 108 | `increase her DMG dealt by $1`, `that boat's TRP` |
| `weapon-scoped-target` | 107 | `Increases this ship's Main Gun efficiency by $1` |
| `formation-side` | 82 | `Increases the FP of your Vanguard by $1` |
| `faction` | 63 | `increases your Eagle Union … ships' FP and AA by $2` |
| `enemy` | 49 | `increases the DMG taken of enemies hit by $4` |
| `ship-class` | 22 | `… of all Fletcher-class DDs in your fleet by $1` |
| `postfix-phrasing` | 21 | `her FP and ACC increases by $3` |
| `multi-binding` | 17 | `increases this ship's Speed by 3, EVA by $2` |
| `ambiguous-hull-collective` | 16 | `Increases the FP of all Cruisers in your fleet by $1` |
| `unusable-parameter` | 16 | `Increases the FP of all BBs in your fleet by $1` (no `$1` slot) |
| `named-ship` | 8 | `increases your Emden's EVA by $1` |
| `random-or-nearby-ally` | 3 | `… of this ship and a random ship in your Vanguard by $3` |
| `unspecified-fleet` | 2 | `increases the fleet's FP, AA, and EVA by $1` |
| `unsupported-self-alias` | 1 | `increases the DMG of this barrage's torpedoes by $3` |

The former `self-alias` family (62 clauses) is **gone**: `this boat's` and
`this unit's` are now extracted as self. See
[self-reference aliases](#self-reference-aliases).

A clause can be blocked on **more than one axis** — `increases her Main Gun
efficiency by $1` is blocked by both an anaphoric recipient *and* a weapon-scoped,
non-stat quantity — so every entry carries the full `blockers` list, not just the
primary family. Fixing one alone would still not extract it.

Two families are worth calling out:

- **`ambiguous-hull-collective`** needs a *sourced decision*, not an extractor.
  "Cruisers" could mean CL, CA, CB or CAV; the game text does not say. Any
  mapping must be recorded as an explicit reconciliation, never guessed.
- **`unsupported-self-alias`** is a guard, not a backlog item. It catches a
  `this <noun>'s` whose noun is not a proven self reference, so a future sync
  cannot smuggle in a new alias unnoticed.

### Unclassified

92 clauses. These are the honest unknowns — mostly a recipient the prose simply
never states (`Increases FP by $1` — whose FP?) and stats we do not model
(`LCK`). The classifier is deliberately **not** widened to sweep them into a
plausible family: a bucket that never fills tells you nothing.

Reading `Increases FP by $1` as a self buff is exactly the invention the whole
extractor refuses to make.

### Two invariants the audit proves on every run

1. **Self coverage did not regress.** **1,319** — the measured value from before
   group targets existed — is a hard **floor**. The count is now *pinned exactly*
   to `1319 + aliasEffects` (see [self-reference aliases](#self-reference-aliases)),
   so growth is always attributed rather than merely observed. Self and
   group buffs are extracted by the same code, so widening one can narrow the
   other. This is not hypothetical: during this work a wider clause window let
   `increases its Speed by 5, and increases your fleet's AA by $1` be swallowed
   as **one** clause, silently dropping two `fleet-all` effects. The baseline is
   the tripwire.
2. **No candidate phrase silently disappears.** The span scan is re-run in the
   audit straight from the descriptions, *independently* of the extractor, and
   compared against the ledger: `1,878 spans = 1,878 ledger entries`. If a phrase
   the extractor used to see stops producing a clause, the two counts diverge and
   the audit fails. An earlier 80-character clause window failed to match 12 real
   clauses — they were not rejected, they were **never seen**. That is the failure
   mode this invariant makes impossible.

### Rejection reasons

Every reason is a decision about a **whole clause**, never about a single stat —
one unrecognized token rejects the entire clause. Reasons are the *first* gate a
clause failed; the ledger's `blockers` list is the complete picture.

| Reason (unit: clause) | Count | Real example |
| --- | ---: | --- |
| `target-ambiguous` | 271 | `increases the DMG of this ship's next Main Gun volley by $2` |
| `stat-unrecognized` | 180 | `increases own damage by $1` |
| `shape-not-extracted` | 147 | `her FP and ACC increases by $3` (chained / postfix) |
| `non-self-target` | 101 | `increases the DMG taken of enemies hit by $4` |
| `target-position-unsupported` | 69 | `Increases the FP of your Vanguard by $1` |
| `target-faction-unsupported` | 51 | `increases all your Sakura Empire ships' FP by $2` |
| `unsupported-pattern` | 46 | `Increases this ship's Main Gun Crit Rate by $5` |
| `binding-ambiguous` | 45 | `increases its DMG taken by Javelin by $2` |
| `target-group-ambiguous` | 33 | `increases the fleet's FP, AA, and EVA by $1` |
| `parameter-missing` | 16 | `Increases the FP of all BBs in your fleet by $1` (no `$1` slot) |
| `target-hull-ambiguous` | 13 | `Increases the FP of all Cruisers in your fleet by $1` |
| `target-named-ship-unsupported` | 12 | `… of all Fletcher-class DDs in your fleet by $1` |
| `target-hull-unrecognized` | 2 | `increases your Emden's EVA by $1` |
| `negative-modifier` | 1 | `increases this ship's DMG to enemy BBs (but not BCs or BBVs) by $1` |

`parameter-nonnumeric` and `parameter-unreferenced` exist as guards and do not
fire on current data.

### Limitations

- **33.9% of ship skills** carry an inferred effect. The other 66% are silence,
  not absence — and every one of those silences is now itemized in the
  [coverage ledger](#extraction-coverage-ledger).
- A **single unrecognized token rejects the whole clause** — `"FP and Spread
  Range by $1"` yields nothing, not even the FP buff. Conservative on purpose.
- No trigger, duration, cooldown, probability or stacking is interpreted. An
  effect gated behind `20% chance ... for 8s` is structurally identical to a
  permanent one — which is precisely why every record carries
  `conditionality: "unresolved"` rather than staying silent.
- Weapon-scoped and armor-scoped buffs are dropped entirely.
- Precision is not formally measured. Every accepted clause was eyeballed against
  the real corpus and the grammar is narrow, but no ground truth exists to score
  against.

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

**Step 1 done** — the [parameter layer](#the-normalized-parameter-layer)
normalizes magnitudes exactly.

**Step 3 done, narrowly** — [stat buffs](#inferred-effects-stat-buffs) are
extracted from prose at high confidence for three recipients (`self`,
`fleet-all`, `fleet-hull`), covering 33.9% of ship skills, with every rejection
not merely counted but classified in the
[coverage ledger](#extraction-coverage-ledger).

Remaining, in order:

2. **Expose `type` as the coarse structured prior it is** — offensive / support /
   defensive / equip — labelled as coarse, never as a role.
4. **The remaining targeted stat buffs.** `fleet-all` and `fleet-hull` are now
   extracted; the recipient dimensions that are *not* are itemized, with a
   recommended extractor each, in the
   [coverage ledger](#extraction-coverage-ledger) — chiefly `formation-side`
   (82), `faction` (63), `ship-class` (22) and `named-ship` (8). Each must bind
   to structured ship data (`formationSide`, `faction`, `className`, ship id)
   rather than to free text. `ambiguous-hull-collective` (16) is **not** an
   extractor problem: "Cruisers" has no sourced hull set, and inventing one is
   forbidden.

Roles, synergy and scoring remain out of reach: they need targeted buffs, and
targeted buffs need step 4.
