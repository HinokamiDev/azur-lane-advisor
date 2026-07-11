import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

describe("repository invariants", () => {
  it("no files under external/ are tracked by git", () => {
    const result = spawnSync("git", ["ls-files", "external"], {
      cwd: projectRoot,
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    const tracked = result.stdout.split("\n").filter((l) => l.trim().length > 0);
    expect(
      tracked,
      `unexpected tracked files under external/: ${tracked.join(", ")}`,
    ).toEqual([]);
  });

  it("no files under .npm-cache/ are tracked by git", () => {
    const result = spawnSync("git", ["ls-files", ".npm-cache"], {
      cwd: projectRoot,
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    const tracked = result.stdout.split("\n").filter((l) => l.trim().length > 0);
    expect(tracked).toEqual([]);
  });
});
