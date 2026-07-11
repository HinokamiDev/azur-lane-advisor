import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export interface GitResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number | null;
}

export function runGit(args: readonly string[], cwd: string): GitResult {
  const result = spawnSync("git", args as string[], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return {
    ok: result.status === 0,
    stdout: (result.stdout ?? "").toString(),
    stderr: (result.stderr ?? "").toString(),
    status: result.status,
  };
}

export class GitError extends Error {
  override readonly name = "GitError";
  constructor(
    message: string,
    readonly detail: { readonly args: readonly string[]; readonly result: GitResult },
  ) {
    super(message);
  }
}

export function requireGit(args: readonly string[], cwd: string, context: string): string {
  const result = runGit(args, cwd);
  if (!result.ok) {
    throw new GitError(
      `${context}: git ${args.join(" ")} failed (status ${String(result.status)})\nstderr: ${result.stderr.trim()}`,
      { args, result },
    );
  }
  return result.stdout;
}

export function isGitRepo(path: string): boolean {
  if (!existsSync(join(path, ".git"))) return false;
  const result = runGit(["rev-parse", "--is-inside-work-tree"], path);
  return result.ok && result.stdout.trim() === "true";
}

export function resolveHeadCommit(repoPath: string): string {
  return requireGit(["rev-parse", "HEAD"], repoPath, `resolve HEAD in ${repoPath}`).trim();
}

export function computeDirSizeBytes(path: string): number {
  if (!existsSync(path)) return 0;
  let total = 0;
  const stack: string[] = [path];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    const st = statSync(current, { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isDirectory()) {
      for (const entry of readdirSync(current)) {
        stack.push(join(current, entry));
      }
    } else if (st.isFile()) {
      total += st.size;
    }
  }
  return total;
}
