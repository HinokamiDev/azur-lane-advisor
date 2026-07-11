import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { Augment, Equipment, Ship, Skill } from "./schemas.ts";
import { MASTER_DIR_REL, normalizeName } from "./sync.ts";
import { z } from "zod";

export type LookupEntity = "ship" | "equipment" | "skill" | "augment";

export interface LookupHit<T> {
  readonly entity: LookupEntity;
  readonly matchedVia: "canonicalId" | "sourceId" | "exactName" | "alias";
  readonly record: T;
}

export interface LookupResult<T> {
  readonly query: string;
  readonly matches: readonly LookupHit<T>[];
  readonly ambiguous: boolean;
}

function loadJson<T>(p: string, schema: z.ZodType<T>): T {
  return schema.parse(JSON.parse(readFileSync(p, "utf8")));
}

export function lookup(
  projectRoot: string,
  entity: LookupEntity,
  query: string,
): LookupResult<Ship | Equipment | Skill | Augment> {
  const root = resolve(projectRoot, MASTER_DIR_REL);
  if (!existsSync(root)) {
    throw new Error(`master data not found at ${root}. Run \`npm run data:sync\` first.`);
  }
  const q = query.trim();

  switch (entity) {
    case "ship":
      return lookupShip(root, q);
    case "equipment":
      return lookupEquipment(root, q);
    case "skill":
      return lookupSkill(root, q);
    case "augment":
      return lookupAugment(root, q);
  }
}

function lookupShip(root: string, q: string): LookupResult<Ship> {
  const ships = loadJson(resolve(root, "ships.json"), z.array(Ship));
  const byId = new Map(ships.map((s) => [s.id, s]));
  const nameIdx = loadJson(
    resolve(root, "indexes/ship-by-name.json"),
    z.record(z.string(), z.array(z.string())),
  );
  const aliasIdx = loadJson(
    resolve(root, "indexes/ship-by-alias.json"),
    z.record(z.string(), z.array(z.string())),
  );
  const sourceIdx = loadJson(
    resolve(root, "indexes/ship-by-source-id.json"),
    z.record(z.string(), z.record(z.string(), z.string())),
  );

  const matches: LookupHit<Ship>[] = [];

  const direct = byId.get(q);
  if (direct) {
    matches.push({ entity: "ship", matchedVia: "canonicalId", record: direct });
    return { query: q, matches, ambiguous: false };
  }

  for (const [_srcName, mapping] of Object.entries(sourceIdx)) {
    const canonical = mapping[q];
    if (canonical && byId.has(canonical)) {
      matches.push({ entity: "ship", matchedVia: "sourceId", record: byId.get(canonical)! });
    }
  }
  if (matches.length > 0) {
    return { query: q, matches, ambiguous: matches.length > 1 };
  }

  const key = normalizeName(q);
  const nameHits = nameIdx[key] ?? [];
  for (const id of nameHits) {
    const r = byId.get(id);
    if (r) matches.push({ entity: "ship", matchedVia: "exactName", record: r });
  }
  const aliasHits = aliasIdx[key] ?? [];
  for (const id of aliasHits) {
    if (matches.some((m) => m.record.id === id)) continue;
    const r = byId.get(id);
    if (r) matches.push({ entity: "ship", matchedVia: "alias", record: r });
  }

  return { query: q, matches, ambiguous: matches.length > 1 };
}

function lookupEquipment(root: string, q: string): LookupResult<Equipment> {
  const equipment = loadJson(resolve(root, "equipment.json"), z.array(Equipment));
  const byId = new Map(equipment.map((e) => [e.id, e]));
  const nameIdx = loadJson(
    resolve(root, "indexes/equipment-by-name.json"),
    z.record(z.string(), z.array(z.string())),
  );
  const sourceIdx = loadJson(
    resolve(root, "indexes/equipment-by-source-id.json"),
    z.record(z.string(), z.record(z.string(), z.string())),
  );

  const matches: LookupHit<Equipment>[] = [];
  const direct = byId.get(q);
  if (direct) {
    matches.push({ entity: "equipment", matchedVia: "canonicalId", record: direct });
    return { query: q, matches, ambiguous: false };
  }
  for (const [_src, mapping] of Object.entries(sourceIdx)) {
    const canonical = mapping[q];
    if (canonical && byId.has(canonical)) {
      matches.push({ entity: "equipment", matchedVia: "sourceId", record: byId.get(canonical)! });
    }
  }
  if (matches.length > 0) {
    return { query: q, matches, ambiguous: matches.length > 1 };
  }
  const key = normalizeName(q);
  const hits = nameIdx[key] ?? [];
  for (const id of hits) {
    const r = byId.get(id);
    if (r) matches.push({ entity: "equipment", matchedVia: "exactName", record: r });
  }
  return { query: q, matches, ambiguous: matches.length > 1 };
}

function lookupSkill(root: string, q: string): LookupResult<Skill> {
  const skills = loadJson(resolve(root, "skills.json"), z.array(Skill));
  const byId = new Map(skills.map((s) => [s.id, s]));
  const direct = byId.get(q);
  const matches: LookupHit<Skill>[] = [];
  if (direct) {
    matches.push({ entity: "skill", matchedVia: "canonicalId", record: direct });
    return { query: q, matches, ambiguous: false };
  }
  const key = normalizeName(q);
  for (const s of skills) {
    if (normalizeName(s.name) === key) {
      matches.push({ entity: "skill", matchedVia: "exactName", record: s });
    }
  }
  return { query: q, matches, ambiguous: matches.length > 1 };
}

function lookupAugment(root: string, q: string): LookupResult<Augment> {
  const augments = loadJson(resolve(root, "augments.json"), z.array(Augment));
  const byId = new Map(augments.map((a) => [a.id, a]));
  const direct = byId.get(q);
  const matches: LookupHit<Augment>[] = [];
  if (direct) {
    matches.push({ entity: "augment", matchedVia: "canonicalId", record: direct });
    return { query: q, matches, ambiguous: false };
  }
  const key = normalizeName(q);
  for (const a of augments) {
    if (normalizeName(a.name) === key) {
      matches.push({ entity: "augment", matchedVia: "exactName", record: a });
    }
  }
  return { query: q, matches, ambiguous: matches.length > 1 };
}
