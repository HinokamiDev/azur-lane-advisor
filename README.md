# Azur Lane Advisor

A private, personal tool for maintaining a structured representation of an
Azur Lane account, and — in later phases — analyzing investments and
constructing fleets.

## Current status

**Phase:** `normalization`

Implemented:

- Project scaffold (strict TypeScript, Vitest, Zod).
- Upstream data-source bootstrap (`npm run data:bootstrap`).
- Factual per-source audit (`npm run data:audit`).
- **Normalized master data v1** (`npm run data:sync`) — ships, equipment,
  skills, augments; canonical IDs, source-ID mapping, field-level
  provenance, conflict / unmatched / invalid-reference reports.
- Data validation (`npm run data:validate`).
- Data lookup CLI (`npm run data:lookup`).
- **Normalized skill parameters** — each skill's `$N` description placeholders are
  bound to their structured value slots and classified per level (`percent`,
  `scalar`, `level-reference`, `prose`, `empty`), with the raw token always
  preserved. This normalizes *magnitudes*, **not effects**: it does not identify
  stats, targets, triggers or roles, which exist only in localized prose. Measure
  it with `npm run skills:audit`; see [docs/skill-data-audit.md](docs/skill-data-audit.md).
- **Inferred self stat buffs** — a conservative extractor reads *"increases this
  ship's FP by `$1`"* out of the English description and records it as an
  `inferredEffect` pointing at the parameter that holds the magnitude. These are
  **inferred from text, not structured game data** (every record says so), they
  cover only buffs to the ship's **own** stats, and coverage is intentionally
  incomplete — **no inferred effect means "not confident", never "no buff"**.
  Every record also carries `conditionality: "unresolved"`: the trigger,
  probability, duration and cooldown are **not** extracted, so a buff must never
  be read as permanent just because no trigger field is present.
- **Personal Dock tracker** (`npm run account`) — ships, levels, skill levels,
  observations, changes, and confirmations, stored locally. See
  [Personal Dock tracker](#personal-dock-tracker).

- **Ship catalog + Equipment web UI** (`npm run web:dev`) — browse ships and
  equipment, edit your Dock, and track equipment as individual physical copies.
- **Ship equipment loadouts** — assign one physical copy to one real ship slot,
  validated against master data. See [Ship loadouts](#ship-loadouts).

- **Applied Ship State v0** (`src/ship-state/applied.ts`) — `shipAtAppliedState()`
  derives a **coherent** ship: one selected limit-break stage, with retrofit
  `"none"` or `"full"`. **This is the input any future advisor/scoring code must
  use.** The top-level `baseStats` / `equipmentSlots` / `skillIds` are a legacy
  compatibility view with a **mixed basis** (LB0 stats bolted to max-LB slots and
  skills, for 874 of 877 ships) — scoring off them scores a ship that never
  exists. Retrofit deltas are layered on deliberately: stats stay sparse and never
  NaN, a replaced skill removes the old one, slots match by stable index, and a
  hull change **re-derives** `formationSide` from the source-backed hull catalog.
  **Partial retrofit node selection is not supported** — a node's stat effect
  exists upstream only as prose. Measure it with `npm run ships:audit`; see
  [docs/ship-data-inventory.md](docs/ship-data-inventory.md).
- **Equipment audit** (`npm run equipment:audit`) — a measurement-only inventory
  of what is known about each equipment item. See
  [docs/equipment-data-inventory.md](docs/equipment-data-inventory.md).
- **Equipment Stat Contribution Model v0** (`src/equipment/equipment-stats.ts`) —
  `getEquipmentStatContributions(equipment, enhancementLevel)` returns an item's
  structured stat contribution at a given enhancement (`stats[].values[level]`).
  Levels are **validated, never clamped**; a missing stat is `null`, a
  source-stated `0` stays `0`, and it can never return `NaN`. It models **only**
  flat stat lines — **no** weapon DPS, aircraft performance, gear skills, or
  allocation. Account copy enhancement is passed in later by the fit engine.
- **Ship Demand Profile v0** (`src/ship-state/demand.ts`) —
  `getShipDemandProfile(appliedState)` returns a deterministic, explainable
  profile of which equipment stats a ship wants and why, from hull type,
  formation side, applied equipment slots, and accepted **self** skill buffs.
  Weights are capped at 1.0 and never `NaN`; it reads **only** Applied Ship
  State. This is the demand side of a future fit engine — it does **not** score
  equipment, model weapon DPS, or allocate anything.
- **Equipment Fit Engine v0** (`src/equipment-fit/fit.ts`) —
  `analyzeEquipmentFit(...)` combines the existing compatibility gate, the
  equipment stat contribution model, and the ship demand profile into a
  **stat-fit** analysis for one ship slot (`fitScore`, breakdown, matched /
  unmatched contributions, warnings, confidence), and `rankEquipmentFits(...)`
  orders candidates for that slot. Compatibility is a hard gate (incompatible →
  score 0). It is **stat-fit only** — it does **not** model weapon DPS, aircraft
  payload, or gear skills (it warns when those are unmodeled), does **not**
  allocate equipment across ships, and does **not** read personal inventory. See
  [docs/equipment-fit-engine.md](docs/equipment-fit-engine.md).
- **Advisor v0** (`src/advisor/`, Advisor tab, `GET /api/advisor/fleets`) — an
  **explainable heuristic**, *not an optimizer*. It answers "what should I improve
  in my saved fleets?": which positions are empty, which assigned ships look
  underbuilt, and which Dock ships are good candidates for a position **and why**.
  - It reads every progression-sensitive fact through **Applied Ship State**
    (`shipAtAppliedState()`), never the legacy mixed-basis top-level fields.
  - The Dock records no limit-break or retrofit state, so v0 **assumes** max limit
    break and no retrofit, and says so on every recommendation
    (`progression-assumed`) rather than passing the assumption off as your real
    progression.
  - The score is always shown **in named parts** (applied stats, level, loadout,
    self/support/received buffs), never as one opaque number.
  - **Stats are NOT level-adjusted.** The growth coefficients are in local data
    (MrLar `scaling` and Fernando `growth` agree on all 750 shared ships), but
    **no local source states the formula that consumes them** — the game's own
    `attrs_growth` table would be raw-EN `ship_data_statistics.json`, which is a
    2-byte stub here. It is not guessed: curve-fitting a game rule would produce
    confident, precise, wrong numbers. Stats therefore come from the selected
    limit-break stage, level is used **only** as a separate readiness signal
    (`levelScore`), and every candidate carries a
    `level-stat-projection-unavailable` warning. `npm run ships:audit` reports the
    whole finding. To enable projection, source the formula and record it in
    `src/normalization/level-formula.ts`.
  - **Each empty position is recommended a *different* ship.** A ship stands in
    one slot, so a primary recommendation is *claimed* and cannot be recommended
    again elsewhere. Primaries are handed out **greedily in canonical position
    order** — this is a unique-assignment rule, **not** an optimizer: a better
    overall fleet may exist and Advisor v0 does not search for it.
  - **Equipment is scored on readiness only** — how many slots are filled. v0 does
    not model what the equipment *does*: no DPS, no best-in-slot ranking.
  - Only **accepted** inferred skill effects add score. **Deferred or unclassified**
    effects add nothing and *lower confidence* (`high` / `medium` / `low` /
    `unknown`), so a ship may be better than it scores.
  - **Read-only.** It never mutates the Dock, fleets, loadouts or equipment, and
    it will not even create the account file.
  - Not implemented: automatic fleet generation, optimization, tier lists.
- **Surface fleet formation rules** (`src/fleet/formation.ts`) — the domain
  foundation only. See [Fleet formation](#fleet-formation).
- **Saved manual fleet templates** — fleet CRUD and position assignment in the
  account domain and the local API. See [Saved fleets](#saved-fleets).
- **Fleets tab** (`npm run web:dev`) — a manual fleet builder in the browser.
  See [Fleets tab](#fleets-tab).

Not yet implemented:

- Submarine fleet building.
- Fleet optimization and automatic fleet generation. (Advisor v0 *recommends*
  and *explains*; it does not search for an optimal fleet.)
- Equipment damage / DPS math and best-in-slot equipment ranking.
- Augment, retrofit, affinity, oath, and duplicate-ship tracking.
- Account screenshot import, OCR.
- Recommendation logic and tier lists.

## Fleet formation

Surface formation eligibility is **derived from master data**, not from the hull
code and not from game knowledge. Normalization reads the game's own `team_type`
from `EN/ShareCfg/ship_data_by_type.json` (keyed by hull-type id) into
`ship.formationSide`, which is one of `main`, `vanguard`, `submarine`, or
`unsupported`. A hull the source does not classify becomes `unsupported` and is
never silently defaulted into a real side. The field carries provenance back to
that file.

This resolves every special hull from the source itself: Repair and Monitor are
`main`; Large Cruiser and Munition Ship are `vanguard`; Aviation Submarine is
`submarine`; and the Tempesta sailing frigates split across all three sides.

`src/fleet/formation.ts` defines the **canonical six positions** of a normal
surface fleet — `main-wing-1`, `main-flagship`, `main-wing-2`, `vanguard-lead`,
`vanguard-middle`, `vanguard-rear` — in deterministic order, with exactly one
flagship. Position ids are stored identities; display labels are derived
separately. `evaluatePlacement` answers whether a ship may occupy a position and
returns structured reasons.

The module is pure formation rules. It has **no** Dock ownership, duplicate-ship,
or occupied-position logic — those belong to a saved-fleet layer that does not
exist yet. **Submarine fleet building is not implemented**, and there are no
saved fleets and no fleet UI.

## Saved fleets

**Saved manual fleet templates** now exist in the account domain and the local
API. A fleet records which of your Dock ships you intend to put in which of the
**six canonical surface positions**; every assignment is validated against
`evaluatePlacement`, so a main-fleet ship cannot stand in a vanguard position, a
vanguard ship cannot stand in a main one, and a submarine cannot stand in either.

Rules:

- A fleet **may remain incomplete**, or completely empty — that is a normal,
  savable state, not an error.
- **A ship cannot repeat within one fleet**, and a position holds at most one
  ship. An occupied position is never silently replaced.
- **Separate templates may reuse the same ship.** Cross-fleet exclusivity is
  deliberately not enforced: a template is a plan, not a deployment.
- Fleet names are trimmed and bounded; they need **not** be unique. A fleet with
  no name given gets the first free `Fleet N`. Identity is a generated id, so
  renaming is free.

A fleet stores only `fleetId`, `name`, `members` (`positionId` + `shipId`), and
timestamps. Names, levels, hulls, portraits, formation sides, position labels and
loadouts are **never** stored — they all resolve from current master + Dock data
at read time. Account files written before saved fleets load with `fleets: []`.

Deleting a fleet, or removing a member, touches nothing else: Dock ships,
progression, inventory and loadouts are all left exactly as they were.

A stored member that no longer resolves — its ship left the Dock, its ship is
gone from master data, its position is no longer canonical, or its formation side
no longer suits its position — is **preserved and reported**, never silently
deleted, moved or repaired. Such a fleet reports `needs-attention`.

Status is purely structural (`empty`, `incomplete`, `complete`,
`needs-attention`) and counts only. **There is no scoring, synergy evaluation,
optimizer or recommendation** — nothing here judges whether a fleet is good.

### Fleets tab

The web UI has a third tab, **Fleets**: a manual fleet builder. You can keep
**several fleet templates** side by side, create, rename and delete them, and
edit the selected one.

The editor shows the **six canonical surface positions**, grouped into Main Fleet
and Vanguard, with the **flagship** marked. Assigning opens a picker of your Dock
ships, searchable by name, alias or canonical ID. **Only ships the API reports as
compatible are selectable** — the browser never decides eligibility itself, so a
vanguard ship is not offered for a main position and a submarine is offered
nowhere. Ships already used elsewhere in the same fleet, and ships incompatible
with the position, are reported as counts rather than shown as choices.

**Incomplete fleets are allowed** — a fleet may stay partly filled, or empty.
There is no Change or Swap: the flow is remove, then assign. A fleet whose stored
members no longer resolve shows a **Needs attention** banner listing them; nothing
is silently repaired.

**No scoring or optimizer exists yet.** Status is structural only, and nothing
recommends or auto-fills a fleet.

## Prerequisites

- Node.js `>=24`
- npm (bundled with Node)
- `git` on `PATH`
- Internet access for the first `npm run data:bootstrap`

The project uses a **project-local npm cache** (`.npm-cache/`), configured in
`.npmrc`. No global installation is required.

## Setup

```
npm install
```

## Data workflow

```
npm run data:bootstrap        # fetch or update external/ clones + upstream-sources.json
npm run data:sync             # regenerate data/generated/master/
npm run data:validate         # verify generated master data
```

Optional inspection:

```
npm run data:audit            # regenerate the per-source audit + Lycoris samples
```

## Lookup CLI

```
npm run data:lookup -- ship "Belfast"
npm run data:lookup -- ship "Bel"                    # alias
npm run data:lookup -- id ship 20212                 # by canonical id
npm run data:lookup -- id ship 202121                # by AzurLaneTools LB variant id
npm run data:lookup -- equipment "Beaver Squad Tag"
npm run data:lookup -- id equipment 500
npm run data:lookup -- id skill <skill-id>
npm run data:lookup -- id augment <augment-id>
```

The lookup reports ambiguity (multiple matches) instead of choosing
arbitrarily and exits non-zero if a query returns no matches.

## Ship catalog (web UI)

Every ship from master data, as a searchable portrait grid — and, since the
personal Dock landed in the browser, **the place you can edit your own progress
without the CLI**.

Click (or focus and press Enter on) any card to open its detail panel: portrait,
faction, hull, rarity, canonical ID, the ship's real skills with their true
maximum levels, and your saved progress. From there you can **add the ship to
your Dock, edit its level and skill levels, record the observation date, and
confirm that nothing has changed**. Cards show an **In Dock** badge and your
saved level once the account loads.

The web UI and the CLI read and write **the same local account file**
(`.local/account.json`, or `AZUR_LANE_ACCOUNT_PATH`) through the same account
domain — edit in either, see it in both. **Review sessions remain CLI-only.** The
app stays local-first: no account, no sign-in, no cloud service, and the account
API is bound to localhost and served by the same Vite process (dev *and*
preview).

### Equipment tab

Switch to **Equipment** in the header for the full equipment catalog (928 items),
searchable by name, alias, or canonical ID. Clicking a card opens its detail
panel: icon, rarity, type, faction, stats, hull compatibility, and your
inventory.

Inventory is modelled as **physical copies, not a quantity.** Each copy you add
is a separate record with its own stable copy ID and its own **enhancement
level**, so you can own the same Twin 410mm gun at +10, +6, and +0
simultaneously; editing or removing one never touches the others. Cards show
`Owned ×3`.

Enhancement is validated against each item's **real maximum from master data**,
which is per-item — the observed caps are +3, +6, +7, +10, +11, and +13, so no
fixed cap is assumed.

A copy can be **equipped to a ship slot** — see [Ship loadouts](#ship-loadouts).
An equipped copy reports where it sits (`Equipped on Belfast · Slot 1 / CL Gun`)
and cannot be deleted until it is unequipped; its enhancement stays editable
while equipped.

There is no fleet builder or optimizer. Equipment icons load remotely at display
time and **80 of 928 items have no icon** — those show a placeholder. Inventory
stays in the same local account file and requires no cloud service.

### Ship loadouts

A ship's detail panel has a **Loadout** section listing that ship's **real
slots**, taken from master data (`ship.equipmentSlots`) — never invented. Empty
slots offer **Assign**; the picker lists only the physical copies you own that
actually fit, and **Remove** unequips just that one slot.

An assignment is accepted only if **all** of these hold:

1. **The slot accepts the item's type.** Each slot carries master's own accepted
   equipment-type list. This is what distinguishes a main slot from a secondary
   one: a CA's slot 1 accepts `ca_gun`, while its slot 2 accepts `dd_gun` — that
   slot *is* the secondary battery.
2. **The item's hull allow-lists accept the hull.** Equipment carries
   `equippableMain` and `equippableSub` — the hulls that may carry it as a
   primary armament and as a secondary. A CL gun lists `cl` under *main*; a DD
   gun lists `ca` under *sub*, which is how a heavy cruiser legitimately mounts
   destroyer guns as its secondaries.
3. **The item's `hullRestriction` does not exclude the hull.** This is an
   *exclusion* list and it **overrides** the allow-list: two records (SY-1
   Missile, SY-1A) name `dd` in both, and the restriction wins.

Main-versus-secondary is therefore never guessed from a slot's index or role —
it falls out of `(hull, equipment type)`, which the data determines
unambiguously (of the 89 hull/type pairs that occur, none is classified
inconsistently).

Two invariants are enforced on every write: one physical copy is equipped in at
most **one** place, and one slot holds at most **one** copy.

Assignments store only `copyId`, `shipId`, `slotId`, and timestamps. No name,
type, icon, or compatibility data enters your account file — all of it resolves
from current master data at display time. Account files written before loadouts
existed load unchanged, with an empty assignment list.

```
npm run web:dev        # prepare the browser catalog, then start the dev server
npm run web:build      # prepare, typecheck, and build the static site to web/dist/
npm run web:preview    # preview the existing production build
```

`web:dev` and `web:build` run `npm run web:prepare` first, which generates
`web/public/generated/ship-catalog.json` from the **existing generated master
data**. If the asset-reference catalog is missing it is produced by calling
`assets:sync`. Preparation **never** runs `data:bootstrap` or `data:sync` for
you — if master data is missing it stops and tells you which command to run.

- **Portraits load remotely at display time.** No image is bundled, downloaded,
  or cached, and no image is committed. Each card tries its thumbnail
  references first and falls back to a painting only if those fail.
- **Missing images fall back to a placeholder.** 48 of 877 ships have no image
  from any provider; their cards still render in full.
- Both the browser catalog (`web/public/generated/`) and the build output
  (`web/dist/`) are **gitignored**.
- Search matches English name, aliases, and canonical ID, locally and with no
  network request. It is **whitespace-insensitive**, so `BEL   fast` finds
  Belfast, as do `Belfast`, `BELFAST`, `Bel`, and `20212`.
- If the local account API is unavailable, the **catalog still works** — only the
  personal-Dock controls report an error.

See [Personal Dock tracker](#personal-dock-tracker) for the CLI equivalent and
for what the stored timestamps mean.

## Asset references

Resolve remote image **references** for ship thumbnails, ship paintings, and
skill icons.

```
npm run assets:sync                        # generate the asset-reference catalog
npm run assets:lookup -- ship "Belfast"    # thumbnail + painting candidates
npm run assets:lookup -- ship 20212        # by canonical id
npm run assets:lookup -- skill 10610       # skill icon candidates
npm run assets:lookup -- equipment 34100  # equipment icon candidates
```

> **These commands resolve URLs only. No image file is ever downloaded**, cached,
> or stored. There is no offline asset pack.

`assets:sync` reads the generated master data plus the local upstream sources
and writes a catalog to `data/generated/assets/`, which is **gitignored** like
all other generated data. Each entity is keyed by its canonical master id, and
each candidate records its provider, the original upstream URL, and where in
the source that URL came from. Re-running with identical inputs produces
identical bytes.

**Provider coverage is incomplete, and missing art is a normal result** — a
lookup with no candidate reports that and exits successfully:

| Asset | Providers | Coverage |
|---|---|---|
| Ship thumbnail | Lycoris images | 752 / 877 ships |
| Ship painting | Lycoris images, Fernando | 829 / 877 ships |
| Skill icon | Fernando | 2134 / 3103 skills |
| Equipment icon | Fernando | 848 / 928 equipment |

Augment icons, skins, and faction/hull/rarity icons are **not** resolved —
augment and rarity icons have no provider at all.

> **Game artwork is not licensed under this project's GPL.** Azur Lane artwork
> is the property of Manjuu, Xiamen Yongshi, and Yostar Inc. Both image
> providers currently have **no identifiable license** for their images (see
> [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)), which the CLI warns about
> on every lookup. Resolving a URL grants no right to redistribute the image it
> points to.

## Personal Dock tracker

Track your own ships: which are in your Dock, their level, and their skill
levels.

> **This is manually observed, last-known information — not a live connection
> to your game account.** The tracker only knows what you type into it. It
> never reads, contacts, or logs into Azur Lane.

Personal data is stored **locally**, on your machine only. Default path:

```
.local/account.json          # gitignored — never commit it
```

Override with the `AZUR_LANE_ACCOUNT_PATH` environment variable:

```
AZUR_LANE_ACCOUNT_PATH=/path/to/my-account.json npm run account -- list
```

### Commands

```
npm run account -- init                 # create an empty account file (never overwrites)
npm run account -- add "Belfast"        # add a ship, then prompt for level / skills / date
npm run account -- edit "Belfast"       # record newly observed values
npm run account -- show "Belfast"       # last-known state + recent history
npm run account -- list                 # every ship in your Dock
npm run account -- confirm "Belfast"    # values are still correct — no change recorded

npm run account -- review start         # begin one manual pass through your Dock
npm run account -- review status        # progress of the active pass
npm run account -- review finish        # close the pass and summarise it
```

A ship may be given by name, alias, or canonical id. Ambiguous names are
rejected with the candidates listed — `Enterprise` matches two real ships
(`10706`, the super-rare carrier, and `20232`, the elite light cruiser), so it
must be selected by canonical id:

```
npm run account -- add 10706            # Enterprise (CV), not the CL
```

At a prompt, **press Enter to keep the current value**, or enter `-` to clear
it.

### Observations, changes, and confirmations

The tracker keeps three timestamps apart, because they answer different
questions:

| Field | Meaning |
|---|---|
| `observedAt` | when **you saw** this state in the game |
| `recordedAt` | when the **tracker wrote** the record |
| `lastConfirmedAt` | when you last confirmed the values were **still correct without changing them** |

`edit` records a change (with the previous and new values kept in history).
`confirm` records that nothing changed — it appends a confirmation history
entry and never fabricates a value change. If you run `edit` and change
nothing, the tracker writes nothing and points you at `confirm` instead.

History retains when a ship was added, every value change with its previous and
new value, and every unchanged confirmation.

### Review sessions

A **review session** is one manual pass through your in-game Dock. It tells you
which ships you have already checked and which you still have not.

```
npm run account -- review start        # snapshots the ships currently in your Dock
npm run account -- edit "Belfast"      # -> recorded in the session as CHANGED
npm run account -- confirm "Ayanami"   # -> recorded in the session as CONFIRMED UNCHANGED
npm run account -- review status       # who is done, who is still pending
npm run account -- review finish       # close the pass, summarise what was covered
```

Only one session may be active at a time, and it is written to disk
immediately, so it survives closing the terminal.

`review start` snapshots the ships in your Dock at that moment — that snapshot
is the checklist. While the session is active, each successful `add`, `edit`,
or `confirm` marks that ship reviewed:

| Operation | Counted as |
|---|---|
| `edit` that actually changed a value | changed |
| `confirm` | confirmed unchanged |
| `add` (a new ship, mid-session) | changed, and flagged *added during session* |
| `edit` that changed nothing, or any rejected operation | **not reviewed at all** |

A ship is counted once no matter how often you touch it. A ship added
mid-session is reviewed but is **not** added to the checklist retroactively, so
"pending" keeps meaning "was in your Dock when the pass began and has not been
looked at".

Finishing a pass with ships still pending is fine — the session stays on record
as incomplete, and **unreviewed ships are reported but never touched**: nothing
is confirmed or modified on your behalf. Completed sessions are kept, never
deleted.

A review session only *groups* operations. It does not replace them:
`observedAt`, `recordedAt`, and `lastConfirmedAt` keep exactly the meanings
above, and a change and an unchanged confirmation remain different things.

### Dates

Dates default to **now** if you press Enter. You may also enter a full ISO
date/time (`2026-07-11T18:30:00Z`) or a date only (`2026-07-11`), which is
interpreted as **00:00 UTC on that day**. Timestamps are stored as ISO-8601
UTC instants, so they are timezone-safe.

### What it stores

Personal records reference master data by **canonical id only**. Ship names,
rarity, skill names, and skill caps are resolved from current master data at
display time and are never copied into your account file — so
`npm run data:sync` can refresh master data without rewriting your records.
If a recorded ship or skill can no longer be resolved, the record is kept and
shown as unresolved, never deleted.

Skill levels are validated against the skill's real `maxLevel` from master
data. **Ship level is accepted as any positive integer**: master data defines
no ship level cap, so the game's cap is deliberately not enforced yet.

## Verify

```
npm run typecheck
npm run test
npm run check                 # typecheck + test
```

## Directory overview

| Path | Purpose | Tracked? |
|------|---------|----------|
| `src/account/` | Personal Dock domain, storage, JSON adapter, CLI | yes |
| `src/assets/` | Asset providers, catalog generation, resolver, CLI | yes |
| `src/web-catalog/` | Browser-catalog schema + deterministic generation (Node) | yes |
| `src/web-api/` | Local account API (Vite middleware over the account domain) | yes |
| `web/` | React + Vite ship-catalog UI | yes |
| `web/public/generated/`, `web/dist/` | Generated browser catalog + build output | **no** (gitignored) |
| `src/data-sources/` | Bootstrap + audit + source config | yes |
| `src/normalization/` | Zod schemas, catalogs, cross-source normalization, writer, sync, validate, lookup | yes |
| `src/config/` | Typed project configuration | yes |
| `src/provenance/`, `src/validation/` | Empty boundary modules for later phases | yes |
| `scripts/` | CLI entry points | yes |
| `tests/` | Vitest suites | yes |
| `docs/` | Architecture, per-source audit, master-data + precedence docs | yes |
| `schemas/` | Reserved | yes |
| `data/manifests/` | `upstream-sources.json`, `data-audit.json` | yes |
| `data/samples/upstream/lycoris/` | Verbatim Lycoris samples from the audit | yes |
| `data/generated/master/` | Normalized master data + reports + manifest | **no** (gitignored) |
| `.local/` | **Personal account data** — never commit | **no** (gitignored) |
| `data/cache/` | Reserved | no |
| `external/` | Read-only shallow / partial clones | no |
| `.npm-cache/` | Project-local npm cache | no |

## License

The application source code is licensed **GPL-3.0-only** — see
[`LICENSE`](LICENSE).

Azur Lane and all related copyrights and assets are the property of Manjuu,
Xiamen Yongshi, and Yostar Inc. respectively. This is an unofficial,
non-commercial fan project, not affiliated with them. Game names, artwork,
icons, and other assets are **not** relicensed under GPL by this project.

- [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) — per-dependency and
  per-source license status, including sources whose license could not be
  confirmed.
- [`docs/open-source-distribution.md`](docs/open-source-distribution.md) —
  what is and is not distributed, and why.

## Documentation

- [`docs/architecture.md`](docs/architecture.md) — layered design.
- [`docs/data-sources.md`](docs/data-sources.md) — pointer + pinned sources.
- [`docs/data-source-audit.md`](docs/data-source-audit.md) — generated audit.
- [`docs/master-data.md`](docs/master-data.md) — schemas, canonical-ID policy, provenance, reports.
- [`docs/source-precedence.md`](docs/source-precedence.md) — per-field source precedence.
- [`docs/asset-capability-audit.md`](docs/asset-capability-audit.md) — what the project knows about images (audit only; no assets are fetched).

## Current limitations

- Stat scaling curves and retrofit-node graphs are not generated.
- `AzurLaneTools EN/GameCfg/` and most of `EN/sharecfgdata/` are still
  excluded from the sparse checkout (irrelevant to entity normalization).
- No ship / equipment / skin image binaries are fetched.
- MrLar's retrofit coverage is not guaranteed to be complete for every
  in-game retrofit.
- Lycoris coverage is not the ship-existence oracle: Alsace META is absent.
- Loadouts validate **placement**, not **strength**: nothing scores, ranks, or
  recommends a fit, and nothing is auto-equipped.
- Slot **efficiency** is displayed but is not a compatibility rule, and is not
  applied to stats.
- No ship has a slot accepting the `missile` type, so the two self-contradicting
  missile records are unreachable in practice — the restriction rule is enforced
  regardless.
- Loadouts are per-ship only. There are no fleets, fleet positions, or flagship
  rules.
