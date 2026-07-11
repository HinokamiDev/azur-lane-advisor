import { createHash } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { dirname } from "node:path";

// Stringify with sorted object keys — this is what makes generated JSON
// byte-deterministic across runs. Arrays keep their original order (callers
// decide array ordering).
export function stringifyDeterministic(value: unknown): string {
  return JSON.stringify(sortDeep(value), null, 2) + "\n";
}

function sortDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v !== null && typeof v === "object") {
    const rec = v as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(rec).sort()) sorted[k] = sortDeep(rec[k]);
    return sorted;
  }
  return v;
}

export function writeAtomic(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, contents);
  renameSync(tmp, path);
}

export function sha256(contents: string): string {
  return createHash("sha256").update(contents).digest("hex");
}

export function ensureCleanDir(dir: string): void {
  if (existsSync(dir)) rmSync(dir, { recursive: true });
  mkdirSync(dir, { recursive: true });
}
