import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { Ship, Skill } from "../normalization/schemas.ts";
import { MASTER_DIR_REL } from "../normalization/sync.ts";

/**
 * A factual audit of what skill data this repository ACTUALLY has.
 *
 * Research and measurement only: it computes counts, it does not model effects,
 * assign roles, or score anything. Every number is derived from local files —
 * no network, and nothing is written to generated master data.
 *
 * The load-bearing distinction it enforces: a number appearing INSIDE a
 * description string is not structured data. `values` is a real structured
 * array; `description` is localized prose. See `TIERS`.
 */

/** How reliably a fact can be extracted from the data we actually hold. */
export type Tier = "A" | "B" | "C" | "D";

export const TIERS: Readonly<Record<Tier, string>> = {
  A: "directly structured and reliable",
  B: "derivable through stable structured relationships",
  C: "only available through description-text parsing",
  D: "unavailable or too ambiguous",
};

/** The upstream files this audit reads. Missing required ones are a hard error. */
export interface SourceFile {
  readonly label: string;
  readonly path: string;
  readonly required: boolean;
  readonly exists: boolean;
  readonly bytes: number;
  /** Records held, once parsed. Null when absent or not a keyed object. */
  readonly records: number | null;
  readonly note: string;
}

export interface SkillCounts {
  readonly totalSkills: number;
  readonly totalShips: number;
  readonly shipsWithZeroSkills: number;
  readonly shipsWithSkills: number;
  readonly shipSkillReferences: number;
  readonly unresolvedShipSkillReferences: number;
  /** Skills reachable from at least one ship. */
  readonly skillsAttachedToShips: number;
  /** Skills in master data that no ship references (equipment / enemy / world skills). */
  readonly orphanSkills: number;
  readonly skillsOnMoreThanOneShip: number;
}

/** A structured field that genuinely exists on the normalized skill record. */
export interface StructuredField {
  readonly field: string;
  readonly tier: Tier;
  /** Records carrying a non-empty value. */
  readonly present: number;
  readonly percent: number;
  readonly source: string;
  readonly note: string;
}

/**
 * What a substituted value token actually looks like.
 *
 * `values` turns out NOT to be a clean magnitude table: alongside real numbers
 * it carries barrage level references ("Lv.3") and, in a long tail, raw PROSE
 * fragments ("and Crit Rate by $5%"). It is a substitution table for a text
 * template, not an effect table — which is exactly why magnitude alone cannot
 * be lifted into an effect model.
 */
export interface ValueShapeCounts {
  readonly percent: number;
  readonly seconds: number;
  readonly plainNumber: number;
  /** "Lv.3" — a reference to a barrage/skill level, not a magnitude. */
  readonly levelRef: number;
  /** Prose fragments and annotations embedded in the value slot. */
  readonly prose: number;
}

export interface ParameterisationCounts {
  readonly skillsWithValues: number;
  readonly skillsWithPlaceholders: number;
  /** `$N` placeholder count equals the number of value slots. */
  readonly placeholdersMatchValueSlots: number;
  readonly placeholdersMismatchValueSlots: number;
  /** Every value slot holds exactly `maxLevel` entries. */
  readonly valueSlotsMatchMaxLevel: number;
  readonly valueSlotsMismatchMaxLevel: number;
  readonly skillsWithThreeOrMoreValueSlots: number;
  readonly maxValueSlotsOnOneSkill: number;
  readonly valueShapes: ValueShapeCounts;
}

export interface VariantCounts {
  readonly distinctNames: number;
  readonly namesSharedByMultipleSkills: number;
  readonly distinctDescriptions: number;
  readonly descriptionsSharedByMultipleSkills: number;
}

export interface SpecialFormCounts {
  readonly metaShips: number;
  readonly metaSkills: number;
  readonly retrofitShips: number;
  readonly retrofitShipSkills: number;
  readonly shipsWithUniqueAugment: number;
  readonly uniqueAugmentShipSkills: number;
}

/**
 * A candidate effect family, counted by matching the DESCRIPTION TEXT.
 *
 * These counts are evidence of how much semantic information exists ONLY in
 * prose. They are explicitly NOT a structured extraction, and are reported at
 * tier C for exactly that reason.
 */
export interface TextSignal {
  readonly family: string;
  readonly matches: number;
  readonly percentOfShipSkills: number;
  readonly tier: Tier;
}

export interface SkillAudit {
  readonly sources: readonly SourceFile[];
  readonly counts: SkillCounts;
  readonly skillTypeDistribution: Readonly<Record<string, number>>;
  readonly structuredFields: readonly StructuredField[];
  readonly parameterisation: ParameterisationCounts;
  readonly variants: VariantCounts;
  readonly specialForms: SpecialFormCounts;
  readonly textSignals: readonly TextSignal[];
  readonly statTokens: Readonly<Record<string, number>>;
}

export class SkillAuditError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SkillAuditError";
  }
}

/* ---------------------------------------------------------------------------
 * Source inventory.
 * ------------------------------------------------------------------------- */

interface SourceSpec {
  readonly label: string;
  readonly rel: string;
  readonly required: boolean;
  readonly note: string;
}

/**
 * Every local file that could plausibly carry skill effects.
 *
 * The two `Cfg` stubs are listed deliberately: they are where the game's real
 * buff/effect tables WOULD live, and measuring that they are empty is the
 * central negative finding of this audit.
 */
const SOURCES: readonly SourceSpec[] = [
  {
    label: "normalized skills",
    rel: `${MASTER_DIR_REL}/skills.json`,
    required: true,
    note: "generated master data — the audit's primary input",
  },
  {
    label: "normalized ships",
    rel: `${MASTER_DIR_REL}/ships.json`,
    required: true,
    note: "ship -> skillIds relationships",
  },
  {
    label: "MrLar skills",
    rel: "external/mrlar-azur-lane-data/data/skills.json",
    required: false,
    note: "primary upstream: description, name, type, max, icon, values[][]",
  },
  {
    label: "raw EN skill_data_template",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/skill_data_template.json",
    required: false,
    note: "the game's own skill config: desc, desc_add, type, max_level",
  },
  {
    label: "raw EN skill_data_display",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/skill_data_display.json",
    required: false,
    note: "id + name only — carries no effect data",
  },
  {
    label: "raw EN skill_benefit_template",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/skill_benefit_template.json",
    required: false,
    note: "OpSi skill upgrades; `effect` holds opaque ids into a table we do not have",
  },
  {
    label: "raw EN buffCfg",
    rel: "external/azur-lane-tools-data/EN/buffCfg.json",
    required: false,
    note: "WHERE REAL BUFF EFFECTS WOULD LIVE — present but an empty stub",
  },
  {
    label: "raw EN skillCfg",
    rel: "external/azur-lane-tools-data/EN/skillCfg.json",
    required: false,
    note: "WHERE REAL SKILL EFFECTS WOULD LIVE — present but an empty stub",
  },
  {
    label: "Fernando skills",
    rel: "external/fernando-azur-lane/skill.json",
    required: false,
    note: "id, type, name, desc, icon, max_level — values baked into the prose",
  },
];

function inspectSources(projectRoot: string): SourceFile[] {
  return SOURCES.map((spec) => {
    const path = resolve(projectRoot, spec.rel);
    if (!existsSync(path)) {
      return { ...spec, path: spec.rel, exists: false, bytes: 0, records: null };
    }
    const raw = readFileSync(path, "utf8");
    let records: number | null = null;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) records = parsed.length;
      else if (parsed !== null && typeof parsed === "object") {
        // The game configs carry a non-numeric "all" index key; never count it.
        records = Object.keys(parsed).filter((k) => k !== "all").length;
      }
    } catch {
      records = null;
    }
    return {
      label: spec.label,
      path: spec.rel,
      required: spec.required,
      note: spec.note,
      exists: true,
      bytes: raw.length,
      records,
    };
  });
}

/* ---------------------------------------------------------------------------
 * Text signals. Tier C by construction.
 * ------------------------------------------------------------------------- */

/**
 * Candidate effect families, matched against the DESCRIPTION.
 *
 * Every one of these is tier C: the pattern is prose, not a field. They measure
 * how much meaning is locked in text, which is the whole point of the audit.
 */
const TEXT_FAMILIES: readonly { family: string; pattern: RegExp }[] = [
  // The game writes "DMG", not "damage" — matching only the long form found 50
  // skills instead of 1,140. A reminder that prose matching is brittle by nature.
  { family: "damage", pattern: /\bdamage\b|\bDMG\b/i },
  { family: "barrage", pattern: /barrage/i },
  { family: "stat-buff", pattern: /increase[sd]?\b|\bbuff/i },
  { family: "stat-debuff", pattern: /decrease[sd]?\b|reduce[sd]?\s+(their|enemy)/i },
  { family: "heal", pattern: /\bheal|restore[sd]?\s.*\bHP\b|recover[sd]?\s.*\bHP\b/i },
  { family: "shield", pattern: /\bshield/i },
  { family: "damage-reduction", pattern: /damage taken|DMG taken|reduces? .*(damage|DMG)/i },
  { family: "reload-change", pattern: /\bRLD\b|reload/i },
  { family: "airstrike-support", pattern: /airstrike|air strike/i },
  { family: "torpedo", pattern: /torpedo/i },
  { family: "summon", pattern: /summon|deploy[sd]?\b/i },
  { family: "probability", pattern: /\bchance\b/i },
  { family: "duration", pattern: /\bfor\s+(\$\d+|\d+(\.\d+)?)s\b/i },
  { family: "cooldown", pattern: /\bevery\s+(\$\d+|\d+(\.\d+)?)s\b/i },
  { family: "fleet-restriction", pattern: /\b(your|the same|main) fleet\b|vanguard/i },
  { family: "faction-restriction", pattern: FACTION_PATTERN() },
  { family: "hull-restriction", pattern: /\b(BB|BC|CV|CVL|CA|CL|DD|SS|BM|AR)s\b/ },
];

function FACTION_PATTERN(): RegExp {
  return /Eagle Union|Royal Navy|Sakura Empire|Iron Blood|Dragon Empery|Northern Parliament|Iris Libre|Vichya Dominion|Sardegna Empire|Eastern Radiance|Iris Orthodoxy/i;
}

/** Canonical stat tokens, as they appear in the prose. */
const STAT_TOKENS = ["FP", "TRP", "AVI", "RLD", "AA", "EVA", "ACC", "HP", "ASW", "SPD"] as const;

/* ---------------------------------------------------------------------------
 * The audit.
 * ------------------------------------------------------------------------- */

function readMaster<T>(projectRoot: string, file: string, schema: z.ZodType<T>): T {
  const path = resolve(projectRoot, MASTER_DIR_REL, file);
  if (!existsSync(path)) {
    throw new SkillAuditError(
      `master data not found at ${MASTER_DIR_REL}/${file}. Run \`npm run data:sync\` first.`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (cause) {
    throw new SkillAuditError(`${MASTER_DIR_REL}/${file} is not valid JSON.`, { cause });
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new SkillAuditError(
      `${MASTER_DIR_REL}/${file} does not match the normalized schema. Run \`npm run data:sync\`.`,
    );
  }
  return result.data;
}

/** Distinct `$N` placeholders in a description. */
export function placeholderCount(description: string): number {
  const found = description.match(/\$\d+/g);
  return found === null ? 0 : new Set(found).size;
}

/** Shape of one substituted value token, e.g. "12.0%" / "3.5s" / "40" / "Lv.3". */
export function valueShape(token: string): keyof ValueShapeCounts {
  const t = token.trim();
  if (/^[+-]?[\d.]+%$/.test(t)) return "percent";
  if (/^[+-]?[\d.]+s$/.test(t)) return "seconds";
  if (/^[+-]?[\d.]+$/.test(t)) return "plainNumber";
  if (/^Lv\.?\s?\d+$/i.test(t)) return "levelRef";
  // Anything else is prose that happens to sit in a value slot.
  return "prose";
}

export function auditSkills(projectRoot: string): SkillAudit {
  const skills = readMaster(projectRoot, "skills.json", z.array(Skill));
  const ships = readMaster(projectRoot, "ships.json", z.array(Ship));

  const byId = new Map(skills.map((s) => [s.id, s]));

  // ---- ship <-> skill relationships ----
  let shipsWithZeroSkills = 0;
  let shipSkillReferences = 0;
  let unresolvedShipSkillReferences = 0;
  const attachedCount = new Map<string, number>();

  for (const ship of ships) {
    if (ship.skillIds.length === 0) shipsWithZeroSkills += 1;
    for (const numericId of ship.skillIds) {
      shipSkillReferences += 1;
      const id = String(numericId);
      if (!byId.has(id)) {
        unresolvedShipSkillReferences += 1;
        continue;
      }
      attachedCount.set(id, (attachedCount.get(id) ?? 0) + 1);
    }
  }

  const counts: SkillCounts = {
    totalSkills: skills.length,
    totalShips: ships.length,
    shipsWithZeroSkills,
    shipsWithSkills: ships.length - shipsWithZeroSkills,
    shipSkillReferences,
    unresolvedShipSkillReferences,
    skillsAttachedToShips: attachedCount.size,
    orphanSkills: skills.length - attachedCount.size,
    skillsOnMoreThanOneShip: [...attachedCount.values()].filter((n) => n > 1).length,
  };

  const shipSkills = skills.filter((s) => attachedCount.has(s.id));

  // ---- skill type enum (a REAL structured field) ----
  const skillTypeDistribution: Record<string, number> = {};
  for (const s of skills) {
    const key = `${s.type.code} (${s.type.id})`;
    skillTypeDistribution[key] = (skillTypeDistribution[key] ?? 0) + 1;
  }

  // ---- parameterisation: values[] vs $N placeholders vs maxLevel ----
  let skillsWithValues = 0;
  let skillsWithPlaceholders = 0;
  let placeholdersMatchValueSlots = 0;
  let placeholdersMismatchValueSlots = 0;
  let valueSlotsMatchMaxLevel = 0;
  let valueSlotsMismatchMaxLevel = 0;
  let skillsWithThreeOrMoreValueSlots = 0;
  let maxValueSlotsOnOneSkill = 0;
  const shapes: Record<keyof ValueShapeCounts, number> = {
    percent: 0,
    seconds: 0,
    plainNumber: 0,
    levelRef: 0,
    prose: 0,
  };

  for (const s of skills) {
    const slots = s.values.length;
    if (slots > 0) {
      skillsWithValues += 1;
      if (slots >= 3) skillsWithThreeOrMoreValueSlots += 1;
      if (slots > maxValueSlotsOnOneSkill) maxValueSlotsOnOneSkill = slots;

      // Every slot should hold exactly one entry per skill level.
      if (s.values.every((slot) => slot.length === s.maxLevel)) valueSlotsMatchMaxLevel += 1;
      else valueSlotsMismatchMaxLevel += 1;

      for (const slot of s.values) {
        for (const token of slot) shapes[valueShape(token)] += 1;
      }
    }

    const placeholders = placeholderCount(s.description);
    if (placeholders > 0) {
      skillsWithPlaceholders += 1;
      if (placeholders === slots) placeholdersMatchValueSlots += 1;
      else placeholdersMismatchValueSlots += 1;
    }
  }

  const parameterisation: ParameterisationCounts = {
    skillsWithValues,
    skillsWithPlaceholders,
    placeholdersMatchValueSlots,
    placeholdersMismatchValueSlots,
    valueSlotsMatchMaxLevel,
    valueSlotsMismatchMaxLevel,
    skillsWithThreeOrMoreValueSlots,
    maxValueSlotsOnOneSkill,
    valueShapes: shapes,
  };

  // ---- variants: do skills share a template identity? ----
  const nameCount = new Map<string, number>();
  const descCount = new Map<string, number>();
  for (const s of skills) {
    nameCount.set(s.name, (nameCount.get(s.name) ?? 0) + 1);
    const key = s.description.trim();
    descCount.set(key, (descCount.get(key) ?? 0) + 1);
  }
  const variants: VariantCounts = {
    distinctNames: nameCount.size,
    namesSharedByMultipleSkills: [...nameCount.values()].filter((n) => n > 1).length,
    distinctDescriptions: descCount.size,
    descriptionsSharedByMultipleSkills: [...descCount.values()].filter((n) => n > 1).length,
  };

  // ---- special forms ----
  const skillIdsOf = (subset: readonly (typeof ships)[number][]): Set<string> =>
    new Set(subset.flatMap((s) => s.skillIds.map(String)));

  const metaShips = ships.filter((s) => s.classification.isMeta);
  const retrofitShips = ships.filter((s) => s.retrofit.hasRetrofit);
  const augmentShips = ships.filter((s) => s.uniqueAugmentId !== null);

  const specialForms: SpecialFormCounts = {
    metaShips: metaShips.length,
    metaSkills: skillIdsOf(metaShips).size,
    retrofitShips: retrofitShips.length,
    retrofitShipSkills: skillIdsOf(retrofitShips).size,
    shipsWithUniqueAugment: augmentShips.length,
    uniqueAugmentShipSkills: skillIdsOf(augmentShips).size,
  };

  // ---- structured fields that ACTUALLY exist on the record ----
  const nonEmpty = (predicate: (s: (typeof skills)[number]) => boolean): number =>
    skills.filter(predicate).length;

  const pct = (n: number): number =>
    skills.length === 0 ? 0 : Math.round((n / skills.length) * 1000) / 10;

  const structuredFields: StructuredField[] = [
    {
      field: "id",
      tier: "A",
      present: skills.length,
      percent: pct(skills.length),
      source: "MrLar skills.json / raw EN skill_data_template",
      note: "canonical string id; the ship join key",
    },
    {
      field: "name",
      tier: "A",
      present: nonEmpty((s) => s.name.trim() !== ""),
      percent: pct(nonEmpty((s) => s.name.trim() !== "")),
      source: "MrLar `name`",
      note: "display only — carries no effect semantics",
    },
    {
      field: "type",
      tier: "A",
      present: skills.length,
      percent: pct(skills.length),
      source: "MrLar `type` (0 equip, 1 offensive, 2 defensive, 3 support)",
      note: "the ONLY structured semantic classifier; 4 values, very coarse",
    },
    {
      field: "maxLevel",
      tier: "A",
      present: skills.length,
      percent: pct(skills.length),
      source: "MrLar `max`",
      note: "level cap; indexes into every `values` slot",
    },
    {
      field: "values",
      tier: "A",
      present: skillsWithValues,
      percent: pct(skillsWithValues),
      source: "MrLar `values` / raw EN `desc_add`",
      note: "per-placeholder, per-level MAGNITUDES. Real arrays, not prose.",
    },
    {
      field: "description",
      tier: "C",
      present: nonEmpty((s) => s.description.trim() !== ""),
      percent: pct(nonEmpty((s) => s.description.trim() !== "")),
      source: "MrLar `description` / raw EN `desc`",
      note: "localized prose with $N slots — ALL semantics live only here",
    },
    {
      field: "opsiDescription",
      tier: "C",
      present: nonEmpty((s) => s.opsiDescription !== null),
      percent: pct(nonEmpty((s) => s.opsiDescription !== null)),
      source: "MrLar `opsi_description`",
      note: "Operation Siren variant text; same textual limits",
    },
    {
      field: "opsiValues",
      tier: "A",
      present: nonEmpty((s) => s.opsiValues !== null && s.opsiValues.length > 0),
      percent: pct(nonEmpty((s) => s.opsiValues !== null && s.opsiValues.length > 0)),
      source: "MrLar `opsi_values`",
      note: "OpSi magnitudes, same shape as `values`",
    },
    {
      field: "iconRef",
      tier: "A",
      present: nonEmpty((s) => s.iconRef !== null),
      percent: pct(nonEmpty((s) => s.iconRef !== null)),
      source: "MrLar `icon`",
      note: "display only",
    },
  ];

  // ---- text signals (tier C by construction) ----
  const textSignals: TextSignal[] = TEXT_FAMILIES.map(({ family, pattern }) => {
    const matches = shipSkills.filter((s) => pattern.test(s.description)).length;
    return {
      family,
      matches,
      percentOfShipSkills:
        shipSkills.length === 0 ? 0 : Math.round((matches / shipSkills.length) * 1000) / 10,
      // Matched against prose, never a field. This is precisely why it is C.
      tier: "C",
    };
  });

  const statTokens: Record<string, number> = {};
  for (const token of STAT_TOKENS) {
    const re = new RegExp(`\\b${token}\\b`);
    statTokens[token] = shipSkills.filter((s) => re.test(s.description)).length;
  }

  return {
    sources: inspectSources(projectRoot),
    counts,
    skillTypeDistribution,
    structuredFields,
    parameterisation,
    variants,
    specialForms,
    textSignals,
    statTokens,
  };
}

/* ---------------------------------------------------------------------------
 * Reporting.
 * ------------------------------------------------------------------------- */

export function formatAudit(audit: SkillAudit): string {
  const out: string[] = [];
  const line = (s = ""): void => void out.push(s);

  line("Skill data audit — measurement only, no effect model is implied.");
  line();

  line("Sources inspected");
  for (const s of audit.sources) {
    const state = !s.exists
      ? "MISSING"
      : s.records === null
        ? `${s.bytes} bytes`
        : `${s.records} records`;
    line(`  ${s.label.padEnd(30)} ${state.padStart(16)}  ${s.path}`);
  }
  line();

  const c = audit.counts;
  line("Coverage");
  line(`  skills (normalized)            ${c.totalSkills}`);
  line(`  ships                          ${c.totalShips}`);
  line(`  ships with >= 1 skill          ${c.shipsWithSkills}`);
  line(`  ships with 0 skills            ${c.shipsWithZeroSkills}`);
  line(`  ship -> skill references       ${c.shipSkillReferences}`);
  line(`  unresolved references          ${c.unresolvedShipSkillReferences}`);
  line(`  skills used by >= 1 ship       ${c.skillsAttachedToShips}`);
  line(`  orphan skills (no ship)        ${c.orphanSkills}`);
  line(`  skills shared by > 1 ship      ${c.skillsOnMoreThanOneShip}`);
  line();

  line("Skill type (the only structured semantic field)");
  for (const [k, v] of Object.entries(audit.skillTypeDistribution).sort()) {
    line(`  ${k.padEnd(20)} ${String(v).padStart(6)}`);
  }
  line();

  line("Structured fields on the normalized record");
  for (const f of audit.structuredFields) {
    line(
      `  [${f.tier}] ${f.field.padEnd(18)} ${String(f.present).padStart(6)} (${String(f.percent).padStart(5)}%)  ${f.note}`,
    );
  }
  line();

  const p = audit.parameterisation;
  line("Magnitudes (`values`) — structured, but semantically unbound");
  line(`  skills with values[]                    ${p.skillsWithValues}`);
  line(`  skills with $N placeholders             ${p.skillsWithPlaceholders}`);
  line(`  placeholders == value slots             ${p.placeholdersMatchValueSlots}`);
  line(`  placeholders != value slots             ${p.placeholdersMismatchValueSlots}`);
  line(`  every slot has exactly maxLevel entries ${p.valueSlotsMatchMaxLevel}`);
  line(`  ...exceptions                           ${p.valueSlotsMismatchMaxLevel}`);
  line(`  skills with >= 3 value slots            ${p.skillsWithThreeOrMoreValueSlots}`);
  line(`  most value slots on one skill           ${p.maxValueSlotsOnOneSkill}`);
  line(
    `  value token shapes                      pct=${p.valueShapes.percent} sec=${p.valueShapes.seconds} num=${p.valueShapes.plainNumber} levelRef=${p.valueShapes.levelRef} prose=${p.valueShapes.prose}`,
  );
  line();

  const v = audit.variants;
  line("Variants / template identity");
  line(`  distinct names                 ${v.distinctNames}`);
  line(`  names on > 1 skill id          ${v.namesSharedByMultipleSkills}`);
  line(`  distinct descriptions          ${v.distinctDescriptions}`);
  line(`  descriptions on > 1 skill id   ${v.descriptionsSharedByMultipleSkills}`);
  line();

  const sf = audit.specialForms;
  line("Special forms");
  line(`  META ships ${sf.metaShips} -> ${sf.metaSkills} skills`);
  line(`  retrofit ships ${sf.retrofitShips} -> ${sf.retrofitShipSkills} skills`);
  line(`  ships with a unique augment ${sf.shipsWithUniqueAugment} -> ${sf.uniqueAugmentShipSkills} skills`);
  line();

  line("Text-only signals [tier C] — matched against DESCRIPTION prose, not fields");
  for (const t of audit.textSignals) {
    line(`  ${t.family.padEnd(22)} ${String(t.matches).padStart(5)} (${t.percentOfShipSkills}% of ship skills)`);
  }
  line();

  line("Stat tokens in prose [tier C]");
  line(
    `  ${Object.entries(audit.statTokens)
      .map(([k, n]) => `${k}=${n}`)
      .join("  ")}`,
  );
  line();

  line("Bottom line: no local source carries structured skill EFFECTS.");
  line("`values` gives magnitudes per level; what they mean is prose only.");

  return out.join("\n");
}
