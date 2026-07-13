import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  Augment,
  ConflictRecord,
  Equipment,
  GeneratedManifest,
  HullType,
  Ship,
  Skill,
  SourceName,
  InvalidReference,
  UnmatchedRecord,
} from "./schemas.ts";
import { MASTER_DIR_REL } from "./sync.ts";
import { sha256, stringifyDeterministic } from "./writer.ts";
import { z } from "zod";

export interface ValidateResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

export function validate(projectRoot: string): ValidateResult {
  const root = resolve(projectRoot, MASTER_DIR_REL);
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!existsSync(root)) {
    return {
      ok: false,
      errors: [`master data directory not found: ${root}. Run \`npm run data:sync\` first.`],
      warnings: [],
    };
  }

  const load = <T>(relPath: string, schema: z.ZodType<T>): T => {
    const p = resolve(root, relPath);
    const raw = readFileSync(p, "utf8");
    return schema.parse(JSON.parse(raw));
  };

  const ships = load("ships.json", z.array(Ship));
  const equipment = load("equipment.json", z.array(Equipment));
  const skills = load("skills.json", z.array(Skill));
  const augments = load("augments.json", z.array(Augment));
  const hulls = load("hulls.json", z.array(HullType));
  const manifest = load("manifest.json", GeneratedManifest);
  const conflicts = load("reports/conflicts.json", z.array(ConflictRecord));
  const unmatched = load("reports/unmatched-records.json", z.array(UnmatchedRecord));
  const invalidRefs = load("reports/invalid-references.json", z.array(InvalidReference));
  void conflicts;
  void unmatched;

  // Canonical uniqueness
  const check = <T extends { id: string }>(arr: T[], label: string) => {
    const seen = new Set<string>();
    for (const r of arr) {
      if (seen.has(r.id)) errors.push(`${label} duplicate canonical id ${r.id}`);
      seen.add(r.id);
      if (r.id.trim() === "" || r.id === "NaN" || r.id === "undefined") {
        errors.push(`${label} has invalid id ${JSON.stringify(r.id)}`);
      }
    }
  };
  check(ships, "ships");
  check(equipment, "equipment");
  check(skills, "skills");
  check(augments, "augments");

  // The hull catalog must actually cover the hulls the ships use, AND the hulls
  // a retrofit converts INTO — otherwise applied state cannot re-derive
  // `formationSide` after a hull change and would have to guess.
  const hullIds = new Set(hulls.map((h) => h.id));
  const seenHulls = new Set<number>();
  for (const h of hulls) {
    if (seenHulls.has(h.id)) errors.push(`hulls duplicate hull id ${h.id}`);
    seenHulls.add(h.id);
  }
  for (const ship of ships) {
    if (!hullIds.has(ship.hullType.id)) {
      errors.push(`ship ${ship.id} has hull ${ship.hullType.id} missing from hulls.json`);
    }
    const to = ship.retrofit.effects?.hullChange?.to;
    if (to !== undefined && !hullIds.has(to.id)) {
      errors.push(
        `ship ${ship.id} retrofits into hull ${to.id}, which is missing from hulls.json`,
      );
    }
    if (to !== undefined) {
      const side = hulls.find((h) => h.id === to.id)?.formationSide;
      if (side === "unsupported") {
        // Not an error: the source genuinely may not state a side. But it means
        // applied state will report `unsupported` rather than invent one.
        warnings.push(
          `ship ${ship.id} retrofits into hull ${to.id} (${to.code}), whose fleet side the source does not state`,
        );
      }
    }
  }

  // Source ID string type check (all optional but every present entry
  // must be a string or array of strings)
  const validateSourceIds = <T extends { id: string; sourceIds: { mrlar?: unknown; fernando?: unknown; lycoris?: unknown; azurLaneTools?: unknown } }>(
    arr: T[],
    label: string,
  ) => {
    for (const r of arr) {
      for (const key of ["mrlar", "fernando", "lycoris"] as const) {
        const v = r.sourceIds[key];
        if (v !== undefined && typeof v !== "string") {
          errors.push(`${label} ${r.id} sourceIds.${key} not a string`);
        }
      }
      const alt = r.sourceIds.azurLaneTools;
      if (alt !== undefined) {
        if (!Array.isArray(alt) || !alt.every((v) => typeof v === "string")) {
          errors.push(`${label} ${r.id} sourceIds.azurLaneTools not string[]`);
        }
      }
    }
  };
  validateSourceIds(ships, "ships");
  validateSourceIds(equipment, "equipment");
  validateSourceIds(skills, "skills");
  validateSourceIds(augments, "augments");

  // Reference integrity
  const skillIds = new Set(skills.map((s) => s.id));
  const equipIds = new Set(equipment.map((e) => e.id));
  const augIds = new Set(augments.map((a) => a.id));
  const shipIds = new Set(ships.map((s) => s.id));
  void shipIds;

  for (const ship of ships) {
    for (const sid of ship.skillIds) {
      if (!skillIds.has(String(sid))) {
        // Already surfaced in invalid-references.json; if the report and
        // the actual data agree we don't add another error here (already
        // logged by the report loader). But if it's missing from the
        // report, flag it.
        if (!invalidRefs.some((r) => r.canonicalId === ship.id && String(r.targetId) === String(sid))) {
          errors.push(`ship ${ship.id} references unknown skill ${sid} (missing from invalid-references report)`);
        }
      }
    }
    // Slot defaultEquipmentId points into a separate raw-EN generic-default
    // ID space and is intentionally not validated against the canonical
    // player-facing equipment set. See normalize.ts:validateReferences.
    if (ship.uniqueAugmentId !== null) {
      const t = String(ship.uniqueAugmentId);
      if (!augIds.has(t)) {
        if (!invalidRefs.some((r) => r.canonicalId === ship.id && r.targetType === "augment" && r.targetId === t)) {
          errors.push(`ship ${ship.id} unique augment ${t} missing from invalid-references report`);
        }
      }
    }

    /* -- limit-break stages -------------------------------------------------
     *
     * The stages are what make a ship readable at ONE basis. If they are wrong,
     * every future consumer is wrong in a way that looks like a plausible number,
     * so they are validated rather than trusted.
     */
    const stages = ship.limitBreakStages;
    if (stages.length === 0) {
      errors.push(`ship ${ship.id} has no limit-break stages`);
    } else {
      // Stage identity is explicit, ordered, and never positional.
      const seenStage = new Set<number>();
      const seenSourceId = new Set<number>();
      stages.forEach((st, i) => {
        if (st.stage !== i) {
          errors.push(`ship ${ship.id} stage[${i}] has out-of-order stage number ${st.stage}`);
        }
        if (st.code !== `lb${st.stage}`) {
          errors.push(`ship ${ship.id} stage ${st.stage} has mismatched code ${st.code}`);
        }
        if (seenStage.has(st.stage)) {
          errors.push(`ship ${ship.id} has duplicate stage number ${st.stage}`);
        }
        if (seenSourceId.has(st.sourceStageId)) {
          errors.push(`ship ${ship.id} has duplicate source stage id ${st.sourceStageId}`);
        }
        seenStage.add(st.stage);
        seenSourceId.add(st.sourceStageId);
        if (st.isBase !== (i === 0)) {
          errors.push(`ship ${ship.id} stage ${st.stage} has wrong isBase`);
        }
        if (st.isMax !== (i === stages.length - 1)) {
          errors.push(`ship ${ship.id} stage ${st.stage} has wrong isMax`);
        }
        // A level cap of zero is the source's sentinel for "no further cap" and
        // must never survive into the normalized record as a real cap.
        if (st.levelCap !== null && st.levelCap <= 0) {
          errors.push(`ship ${ship.id} stage ${st.stage} has non-positive levelCap ${st.levelCap}`);
        }
      });

      const base = stages[0]!;
      const max = stages[stages.length - 1]!;

      // The top-level fields are a VIEW onto the stages. If they ever drift, the
      // basis metadata becomes a lie, which is worse than having no basis at all.
      if (JSON.stringify(ship.baseStats) !== JSON.stringify(base.stats)) {
        errors.push(`ship ${ship.id} baseStats does not match its declared basis (limit-break-0)`);
      }
      if (JSON.stringify(ship.equipmentSlots) !== JSON.stringify(max.equipmentSlots)) {
        errors.push(
          `ship ${ship.id} equipmentSlots does not match its declared basis (max-limit-break)`,
        );
      }
      if (JSON.stringify(ship.skillIds) !== JSON.stringify(max.skillIds)) {
        errors.push(`ship ${ship.id} skillIds does not match its declared basis (max-limit-break)`);
      }
      if (ship.basis.mixed !== (stages.length > 1)) {
        errors.push(`ship ${ship.id} basis.mixed disagrees with its stage count`);
      }

      // Sparse stats are legal; a NaN-producing one is not.
      for (const st of stages) {
        if (st.stats === null) continue;
        for (const [stat, value] of Object.entries(st.stats)) {
          if (value !== null && !Number.isFinite(value)) {
            errors.push(`ship ${ship.id} stage ${st.stage} stat ${stat} is not finite`);
          }
        }
      }
    }

    // Armor is a CODE, never a label we invented.
    if (ship.armor !== null && ship.armor.label !== null) {
      errors.push(
        `ship ${ship.id} armor carries a label (${ship.armor.label}); no local source names armor classes`,
      );
    }
  }

  // Indexes point to existing entities
  const shipByName = load("indexes/ship-by-name.json", z.record(z.string(), z.array(z.string())));
  const shipByAlias = load("indexes/ship-by-alias.json", z.record(z.string(), z.array(z.string())));
  const shipBySourceId = load(
    "indexes/ship-by-source-id.json",
    z.record(z.string(), z.record(z.string(), z.string())),
  );
  const equipByName = load("indexes/equipment-by-name.json", z.record(z.string(), z.array(z.string())));
  const equipBySourceId = load(
    "indexes/equipment-by-source-id.json",
    z.record(z.string(), z.record(z.string(), z.string())),
  );

  for (const [name, ids] of Object.entries(shipByName)) {
    for (const id of ids) {
      if (!shipIds.has(id)) errors.push(`ship-by-name[${name}] references unknown ship ${id}`);
    }
  }
  for (const [alias, ids] of Object.entries(shipByAlias)) {
    for (const id of ids) {
      if (!shipIds.has(id)) errors.push(`ship-by-alias[${alias}] references unknown ship ${id}`);
    }
  }
  for (const [srcName, mapping] of Object.entries(shipBySourceId)) {
    for (const [src, canonical] of Object.entries(mapping)) {
      if (!shipIds.has(canonical)) {
        errors.push(`ship-by-source-id[${srcName}][${src}] -> unknown canonical ${canonical}`);
      }
    }
  }
  for (const [name, ids] of Object.entries(equipByName)) {
    for (const id of ids) {
      if (!equipIds.has(id)) errors.push(`equipment-by-name[${name}] references unknown ${id}`);
    }
  }
  for (const [srcName, mapping] of Object.entries(equipBySourceId)) {
    for (const [src, canonical] of Object.entries(mapping)) {
      if (!equipIds.has(canonical)) {
        errors.push(`equipment-by-source-id[${srcName}][${src}] -> unknown canonical ${canonical}`);
      }
    }
  }

  // Provenance references only known sources
  const knownSources = new Set(SourceName.options);
  const checkProv = <T extends { id: string; provenance: Record<string, Array<{ source: string }>> }>(
    arr: T[],
    label: string,
  ) => {
    for (const r of arr) {
      for (const [field, entries] of Object.entries(r.provenance)) {
        for (const p of entries) {
          if (!knownSources.has(p.source as z.infer<typeof SourceName>)) {
            errors.push(`${label} ${r.id} provenance.${field} references unknown source ${p.source}`);
          }
        }
      }
    }
  };
  checkProv(ships, "ships");
  checkProv(equipment, "equipment");
  checkProv(skills, "skills");
  checkProv(augments, "augments");

  // Manifest counts vs actual
  if (manifest.counts.ships !== ships.length)
    errors.push(`manifest ships count ${manifest.counts.ships} != ${ships.length}`);
  if (manifest.counts.equipment !== equipment.length)
    errors.push(`manifest equipment count ${manifest.counts.equipment} != ${equipment.length}`);
  if (manifest.counts.skills !== skills.length)
    errors.push(`manifest skills count ${manifest.counts.skills} != ${skills.length}`);
  if (manifest.counts.augments !== augments.length)
    errors.push(`manifest augments count ${manifest.counts.augments} != ${augments.length}`);

  // Manifest hashes match on-disk file bytes
  for (const f of manifest.files) {
    const p = resolve(root, f.path);
    if (!existsSync(p)) {
      errors.push(`manifest lists missing file ${f.path}`);
      continue;
    }
    const raw = readFileSync(p, "utf8");
    const actual = sha256(raw);
    if (actual !== f.sha256) {
      errors.push(`hash mismatch for ${f.path}: manifest=${f.sha256}, actual=${actual}`);
    }
  }

  // No accidental NaN / undefined values
  const walk = (v: unknown, path: string): void => {
    if (v === null || v === undefined) {
      if (v === undefined) errors.push(`undefined found at ${path}`);
      return;
    }
    if (typeof v === "number") {
      if (Number.isNaN(v)) errors.push(`NaN found at ${path}`);
      if (!Number.isFinite(v)) errors.push(`non-finite number at ${path}`);
      return;
    }
    if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, `${path}[${i}]`));
      return;
    }
    if (typeof v === "object") {
      for (const [k, val] of Object.entries(v)) walk(val, `${path}.${k}`);
    }
  };
  for (const [label, arr] of Object.entries({
    ships,
    equipment,
    skills,
    augments,
  })) {
    for (const r of arr) walk(r, label + "." + r.id);
  }

  // Verify determinism by re-serializing manifest and comparing to disk.
  // If someone hand-edited the manifest, the reserialized version will differ.
  const rawManifest = readFileSync(resolve(root, "manifest.json"), "utf8");
  const reserialized = stringifyDeterministic(manifest);
  if (reserialized !== rawManifest) {
    warnings.push("manifest.json was not stored in deterministic form (key order or whitespace differs)");
  }

  return { ok: errors.length === 0, errors, warnings };
}
