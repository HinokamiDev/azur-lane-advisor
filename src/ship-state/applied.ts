import type {
  FormationSide,
  HullType,
  LimitBreakStage,
  Ship,
  ShipArmor,
  ShipSlot,
  Skill,
  StatBlock,
} from "../normalization/schemas.ts";
import { resolveStage, SHIP_STAT_CODES, type StageSelector } from "../normalization/ship-stats.ts";

/**
 * Applied Ship State v0.
 *
 * The safe replacement for reading a ship's top-level fields.
 *
 * `ship.baseStats`, `ship.equipmentSlots` and `ship.skillIds` are a LEGACY
 * COMPATIBILITY VIEW with a MIXED BASIS: the stats are un-limit-broken while the
 * slots and skills are fully limit-broken. Reading them together describes a
 * ship that never exists. Nothing in this module reads them — every value comes
 * from ONE limit-break stage, plus the retrofit deltas if asked for.
 *
 * v0 supports a selected limit-break stage with retrofit `"none"` or `"full"`.
 * PARTIAL retrofit (choosing individual nodes) is NOT supported: a node's own
 * stat effect exists upstream only as prose, so a per-node applied state cannot
 * be derived without inventing numbers.
 *
 * This is a runtime derivation. It is not written back into master data, and it
 * never mutates the ship it is given.
 */

export type RetrofitMode = "none" | "full";

/** Why a value could not be applied, or was applied with a caveat. */
export type AppliedWarningCode =
  /** A `retro.stats` key that is a hull REBASE or alternate form, not a bonus. */
  | "retrofit-stat-field-skipped"
  /** A `retro` key we read but do not model (`date`, `tags`, …). */
  | "retrofit-field-skipped"
  /** A skill change the source did not express well enough to apply. */
  | "retrofit-skill-change-unknown"
  /** The retrofit adds a skill the ship already has at this stage. */
  | "retrofit-skill-already-present"
  /** A replacement whose displaced skill is not on the ship at this stage. */
  | "retrofit-replaced-skill-absent"
  /** A slot delta naming a slot index this stage does not have. */
  | "retrofit-slot-missing"
  /** A stat bonus for a stat the selected stage does not state. */
  | "retrofit-stat-absent-at-stage"
  /** The hull changed but no hull catalog was supplied to re-derive the side. */
  | "hull-catalog-unavailable"
  /** The hull changed and the source states no fleet side for the new hull. */
  | "formation-side-unsupported"
  /** The stage states no stat block at all. */
  | "no-stat-block-at-stage"
  /** An applied skill id that does not resolve against the skill catalog. */
  | "skill-reference-unresolved";

export interface AppliedWarning {
  readonly code: AppliedWarningCode;
  readonly message: string;
}

/** Why a state could not be derived at all. Distinct from a warning. */
export type AppliedErrorCode = "unknown-limit-break-stage" | "ship-has-no-retrofit";

export interface AppliedStateError {
  readonly code: AppliedErrorCode;
  readonly message: string;
}

/** What went into the state, and what was deliberately left out. */
export interface AppliedSources {
  /** The stage every stat, skill and slot was read from. Never mixed. */
  readonly limitBreakStage: {
    readonly stage: number;
    readonly code: string;
    readonly sourceStageId: number;
  };
  readonly retrofitMode: RetrofitMode;
  readonly applied: {
    readonly statBonuses: number;
    readonly skillChanges: number;
    readonly equipmentSlotChanges: number;
    readonly hullChange: boolean;
  };
  readonly skipped: {
    /** `retro.stats` keys not applied — a rebase, not a bonus. */
    readonly statFields: readonly string[];
    /** `retro` keys not modelled. */
    readonly fields: readonly string[];
    readonly skillChanges: number;
    readonly equipmentSlotChanges: number;
  };
}

export interface AppliedShipState {
  readonly shipId: string;
  readonly name: string;
  readonly limitBreakStage: LimitBreakStage;
  readonly retrofitMode: RetrofitMode;
  readonly hullType: Ship["hullType"];
  readonly formationSide: FormationSide;
  readonly rarity: Ship["rarity"];
  readonly faction: Ship["faction"];
  readonly className: string | null;
  /** SPARSE, exactly like the source. A stat the hull lacks stays ABSENT. */
  readonly stats: StatBlock | null;
  readonly skillIds: readonly number[];
  readonly equipmentSlots: readonly ShipSlot[];
  readonly oilCost: LimitBreakStage["oilCost"];
  readonly armor: ShipArmor | null;
  readonly appliedSources: AppliedSources;
  readonly warnings: readonly AppliedWarning[];
}

export type AppliedShipStateResult =
  | { readonly ok: true; readonly state: AppliedShipState }
  | { readonly ok: false; readonly error: AppliedStateError };

export interface AppliedStateOptions {
  /** `"base"`, `"max"`, or the stage NUMBER. Never an array position. */
  readonly limitBreakStage: StageSelector;
  readonly retrofitMode: RetrofitMode;
  /**
   * The hull catalog (master `hulls.json`).
   *
   * Needed ONLY to re-derive `formationSide` when a retrofit changes the hull.
   * Without it, a hull change leaves the side `unsupported` and warns — this
   * module will not infer a fleet side from a hull code, because the hull code
   * is not what decides it. The game's `team_type` does.
   */
  readonly hulls?: readonly HullType[];
  /** Optional. When given, applied skill ids are checked against it. */
  readonly skills?: readonly Skill[];
}

const isStatCode = (s: string): s is (typeof SHIP_STAT_CODES)[number] =>
  (SHIP_STAT_CODES as readonly string[]).includes(s);

/**
 * Derive the ship as it actually is at one limit-break stage, with or without
 * its retrofit. Pure: the ship, its stages and its slots are never mutated.
 */
export function shipAtAppliedState(
  ship: Ship,
  options: AppliedStateOptions,
): AppliedShipStateResult {
  const { limitBreakStage: selector, retrofitMode, hulls, skills } = options;

  const stage = resolveStage(ship, selector);
  if (stage === null) {
    // Rejected outright rather than silently falling back to another stage: a
    // caller asking for a stage that does not exist has a bug, and quietly
    // handing back a different ship would hide it.
    const available = ship.limitBreakStages.map((s) => `${s.stage} (${s.code})`).join(", ");
    return {
      ok: false,
      error: {
        code: "unknown-limit-break-stage",
        message: `ship ${ship.id} has no limit-break stage ${JSON.stringify(selector)}. Available: ${available || "(none)"}`,
      },
    };
  }

  const effects = ship.retrofit.effects;
  if (retrofitMode === "full" && effects === null) {
    return {
      ok: false,
      error: {
        code: "ship-has-no-retrofit",
        message: `ship ${ship.id} has no retrofit, so retrofitMode "full" is not derivable`,
      },
    };
  }

  const warnings: AppliedWarning[] = [];
  const warn = (code: AppliedWarningCode, message: string) => warnings.push({ code, message });

  // Start from ONE stage. Everything below layers onto this, and nothing reads
  // the top-level legacy fields.
  let stats: StatBlock | null = stage.stats === null ? null : { ...stage.stats };
  let skillIds: number[] = [...stage.skillIds];
  let equipmentSlots: ShipSlot[] = stage.equipmentSlots.map((slot) => ({ ...slot }));
  let hullType: Ship["hullType"] = ship.hullType;
  let formationSide: FormationSide = ship.formationSide;

  let appliedStatBonuses = 0;
  let appliedSkillChanges = 0;
  let appliedSlotChanges = 0;
  let skippedSkillChanges = 0;
  let skippedSlotChanges = 0;
  let appliedHullChange = false;
  let skippedStatFields: readonly string[] = [];
  let skippedFields: readonly string[] = [];

  if (retrofitMode === "full" && effects !== null) {
    /* -- stats ------------------------------------------------------------ */
    // ONLY the structured `statBonuses`. The `retro.stats` keys other than
    // `flat` are a hull-conversion REBASE (a whole new base block), not a bonus;
    // adding them would double-count. They are reported, never applied.
    skippedStatFields = effects.unsupportedStatFields;
    skippedFields = effects.unsupportedFields;
    for (const field of skippedStatFields) {
      warn(
        "retrofit-stat-field-skipped",
        `retro.stats.${field} is a hull rebase or an alternate form, not a bonus; not applied`,
      );
    }
    for (const field of skippedFields) {
      warn("retrofit-field-skipped", `retro.${field} is not modelled; not applied`);
    }

    if (stats === null && effects.statBonuses.length > 0) {
      warn(
        "no-stat-block-at-stage",
        `stage ${stage.code} states no stat block, so ${effects.statBonuses.length} retrofit stat bonus(es) cannot be applied`,
      );
    } else if (stats !== null) {
      for (const bonus of effects.statBonuses) {
        if (!isStatCode(bonus.stat)) continue;
        const current = stats[bonus.stat];
        const base = typeof current === "number" && Number.isFinite(current) ? current : null;
        if (base === null) {
          // The stat is ABSENT at this stage (the hull does not have it) but the
          // SOURCE explicitly grants a bonus for it. The bonus is real data, so
          // it is applied from a zero base — and flagged, because a hull gaining
          // a stat it did not have is worth knowing about.
          warn(
            "retrofit-stat-absent-at-stage",
            `retrofit grants ${bonus.stat} +${bonus.value} but stage ${stage.code} does not state ${bonus.stat}; applied from 0`,
          );
        }
        const next = (base ?? 0) + bonus.value;
        // Structurally impossible given the guards above, but stats must NEVER
        // be NaN — that is the whole reason this module exists.
        if (!Number.isFinite(next)) continue;
        stats[bonus.stat] = next;
        appliedStatBonuses += 1;
      }
    }

    /* -- skills ----------------------------------------------------------- */
    for (const change of effects.skillChanges) {
      if (change.kind === "unknown") {
        // The source did not say what this change IS. Guessing would be worse
        // than not applying it.
        skippedSkillChanges += 1;
        warn(
          "retrofit-skill-change-unknown",
          `retrofit skill change for skill ${change.skillId} is of unknown kind; not applied`,
        );
        continue;
      }
      if (change.kind === "replaced") {
        const old = change.replacesSkillId;
        const at = old === null ? -1 : skillIds.indexOf(old);
        if (at >= 0) {
          // Replace IN PLACE so the skill order stays meaningful and stable.
          skillIds.splice(at, 1);
        } else if (old !== null) {
          warn(
            "retrofit-replaced-skill-absent",
            `retrofit replaces skill ${old} with ${change.skillId}, but ${old} is not on the ship at stage ${stage.code}; the new skill is still added`,
          );
        }
      }
      if (skillIds.includes(change.skillId)) {
        warn(
          "retrofit-skill-already-present",
          `retrofit adds skill ${change.skillId}, which the ship already has at stage ${stage.code}; not duplicated`,
        );
      } else {
        skillIds.push(change.skillId);
      }
      appliedSkillChanges += 1;
    }

    /* -- equipment slots -------------------------------------------------- */
    // Matched by the STABLE `slotIndex`, never by array position.
    for (const delta of effects.equipmentSlotChanges) {
      const slot = equipmentSlots.find((s) => s.slotIndex === delta.slotIndex);
      if (slot === undefined) {
        skippedSlotChanges += 1;
        warn(
          "retrofit-slot-missing",
          `retrofit changes slot ${delta.slotIndex}, which stage ${stage.code} does not have; not applied`,
        );
        continue;
      }
      if (delta.efficiencyDelta !== null) slot.efficiency += delta.efficiencyDelta;
      if (delta.mountDelta !== null) slot.base += delta.mountDelta;
      if (delta.preloadDelta !== null) slot.preload += delta.preloadDelta;
      if (delta.equipmentTypes !== null) slot.equipmentTypes = [...delta.equipmentTypes];
      if (delta.defaultEquipmentId !== null) slot.defaultEquipmentId = delta.defaultEquipmentId;
      appliedSlotChanges += 1;
    }

    /* -- hull, and therefore the fleet side -------------------------------- */
    if (effects.hullChange !== null) {
      hullType = effects.hullChange.to;
      appliedHullChange = true;
      // `formationSide` is a property of the HULL, so a hull change invalidates
      // it. It is RE-DERIVED from the hull catalog — the game's own `team_type` —
      // and never carried over, and never guessed from the hull code.
      const entry = hulls?.find((h) => h.id === hullType.id);
      if (hulls === undefined) {
        formationSide = "unsupported";
        warn(
          "hull-catalog-unavailable",
          `retrofit changes hull to ${hullType.code}, but no hull catalog was supplied; formation side is unsupported`,
        );
      } else if (entry === undefined || entry.formationSide === "unsupported") {
        formationSide = "unsupported";
        warn(
          "formation-side-unsupported",
          `the source states no fleet side for hull ${hullType.code}; formation side is unsupported`,
        );
      } else {
        formationSide = entry.formationSide;
      }
    }
  }

  const state: AppliedShipState = {
    shipId: ship.id,
    name: ship.names.en ?? ship.names.jp ?? ship.id,
    limitBreakStage: stage,
    retrofitMode,
    hullType,
    formationSide,
    rarity: ship.rarity,
    faction: ship.faction,
    className: ship.className ?? null,
    stats,
    skillIds,
    equipmentSlots,
    // Armor is carried through unchanged: the retrofit source states no
    // structured armor delta, and an armor change is not something to infer.
    oilCost: stage.oilCost,
    armor: ship.armor,
    appliedSources: {
      limitBreakStage: {
        stage: stage.stage,
        code: stage.code,
        sourceStageId: stage.sourceStageId,
      },
      retrofitMode,
      applied: {
        statBonuses: appliedStatBonuses,
        skillChanges: appliedSkillChanges,
        equipmentSlotChanges: appliedSlotChanges,
        hullChange: appliedHullChange,
      },
      skipped: {
        statFields: skippedStatFields,
        fields: skippedFields,
        skillChanges: skippedSkillChanges,
        equipmentSlotChanges: skippedSlotChanges,
      },
    },
    warnings,
  };

  if (skills !== undefined) {
    for (const w of validateAppliedSkills(state, skills)) warnings.push(w);
  }

  return { ok: true, state };
}

/**
 * Check every applied skill id against the skill catalog.
 *
 * Separate from the derivation so the core stays pure and usable without the
 * catalog — a caller that has it gets the check, one that does not still gets a
 * state.
 */
export function validateAppliedSkills(
  state: AppliedShipState,
  skills: readonly Skill[],
): AppliedWarning[] {
  const known = new Set(skills.map((s) => s.id));
  const out: AppliedWarning[] = [];
  for (const id of state.skillIds) {
    if (!known.has(String(id))) {
      out.push({
        code: "skill-reference-unresolved",
        message: `applied skill ${id} does not resolve against the skill catalog`,
      });
    }
  }
  return out;
}

/**
 * One stat of an applied state. `null` for "the hull does not have it" — NEVER
 * NaN, and never 0 standing in for absent.
 */
export function getAppliedShipStat(
  state: AppliedShipState,
  stat: (typeof SHIP_STAT_CODES)[number],
): number | null {
  const value = state.stats?.[stat];
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

/** The skills the ship actually has in this applied state. */
export function listAppliedSkills(state: AppliedShipState): readonly number[] {
  return state.skillIds;
}

/** The slots as they actually are in this applied state. */
export function listAppliedEquipmentSlots(state: AppliedShipState): readonly ShipSlot[] {
  return state.equipmentSlots;
}
