# Equipment Fit Engine v0

`src/equipment-fit/fit.ts` — `analyzeEquipmentFit(...)` and `rankEquipmentFits(...)`.

The first integration layer over three existing pieces. It answers exactly one
question:

> For this ship and this slot, how well does this equipment fit, based on its
> stat contribution measured against the ship's stat demand?

```text
  compatibility gate            (src/account/compatibility.ts, reused unchanged)
+ equipment stat contribution   (src/equipment/equipment-stats.ts)
+ ship demand profile           (src/ship-state/demand.ts)
= a stat-fit analysis for ONE slot
```

## What it does

`analyzeEquipmentFit(appliedShipState, slot, equipment, enhancementLevel, ctx?)`
returns `{ ok: true, analysis } | { ok: false, error }`. The `analysis` carries
`shipId`, `shipName`, `slotId`, `equipmentId`, `equipmentName`, `equipmentRarity`,
`enhancementLevel`, `compatible`, `placement`, `fitScore`, a `scoreBreakdown`,
`matchedContributions[]`, `unmatchedContributions[]`, `warnings[]`,
`explanation[]`, and `confidence`.

Ship data is read **only** through Applied Ship State — never the legacy
`baseStats` / `skillIds` / `equipmentSlots`.

## Compatibility is a hard gate

Legality is decided by the **existing** `evaluateAssignment` in
`src/account/compatibility.ts` — the single source-backed authority — not by any
new rule here. The fit engine builds the account-shaped views it expects from the
applied state + normalized equipment (the same id→code mapping master data uses)
and hands it a neutral probe (`inDock: true`, empty assignments), so only the
three *legal* reasons can fire: `equipment-type-not-allowed`, `hull-not-compatible`,
`hull-restricted`.

If the item cannot legally go in the slot, the analysis is `compatible: false`
with **`fitScore: 0`**, the compatibility reasons as warnings, and no scored
contributions.

## Fit score (stat fit only)

For a compatible item, each equipment stat contribution at the requested
enhancement is matched against the ship's demand:

- raw magnitudes are normalized: `strength = min(1, value / STAT_SCALE[stat])`,
  a **coarse** scaling (not game math) kept in this module. HP has a large
  denominator so a big +HP number cannot dominate a modest +EVA/+AVI; small
  stats (RLD/HIT) get a small denominator so their real value is not lost.
- a stat the ship **demands** becomes a `matchedContribution`
  (`matchedValue = strength × demandWeight`); a stat with **no demand** becomes an
  `unmatchedContribution` and adds nothing.

`scoreBreakdown` = `{ compatibilityScore, statMatchScore, demandCoverageScore,
unsupportedPerformancePenalty, confidencePenalty, totalFitScore }`, all `0..100`,
deterministic, never `NaN`. `totalFitScore = 0.65·statMatchScore +
0.35·demandCoverageScore − unsupportedPerformancePenalty − confidencePenalty`,
clamped to `0..100` (and forced to `0` when incompatible).

## Unmodeled performance

Many items carry unnormalized weapon/aircraft performance and skills (see
[the equipment data inventory](equipment-data-inventory.md)). The fit engine
still scores a weapon's normalized **stat lines** (FP/TRP/AVI/…), but it does
**not** claim to have evaluated damage/reload/armor modifiers, plane payloads, or
gear skills. It emits `weapon-performance-not-modeled`,
`aircraft-performance-not-modeled`, and `equipment-skills-not-modeled` warnings
where applicable; these **withhold** score and lower confidence but never add
positive score. Demand-profile and stat-contribution warnings are surfaced too.

## Confidence

`high` (compatible, a clear stat match, no unmodeled-performance flags), `medium`
(partial match, some unmodeled performance, or an uncertain hull demand), `low`
(compatible but nothing the ship wants), `unknown` (no stat contribution or a
ship whose demand could not be derived). Incompatible items are `low` with score
`0`.

## Ranking one slot

`rankEquipmentFits(analyses)` returns a deterministic ordering for **one ship
slot**: compatible first, then higher `fitScore`, then better confidence, then
rarer, then name, then id.

## Boundaries (what v0 is NOT)

- It is **stat-fit only**. It does **not** model weapon DPS, aircraft
  payload/performance, or gear skills.
- It does **not** allocate equipment across ships, enforce cross-ship
  uniqueness, choose inventory copies, or auto-equip.
- It does **not** read personal inventory or account data — copy enhancement is
  supplied by callers later.
- It ranks candidate equipment for **one** ship slot; it is not an optimizer or
  an allocation engine.
