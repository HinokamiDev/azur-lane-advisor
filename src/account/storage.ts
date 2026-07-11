import { resolve } from "node:path";
import type { AccountDocument } from "./schemas.ts";

/**
 * The only way the domain and CLI touch persistence. Neither performs raw
 * filesystem operations; swapping in a different backend later means
 * implementing this interface, nothing else.
 */
export interface AccountStorage {
  /** Human-readable location, for CLI output. */
  readonly location: string;
  exists(): Promise<boolean>;
  /** Throws AccountError("account-not-found" | "malformed-account-file" | "unsupported-schema-version"). */
  load(): Promise<AccountDocument>;
  /** Must leave any existing valid document intact if the write fails. */
  save(doc: AccountDocument): Promise<void>;
}

export const DEFAULT_ACCOUNT_PATH_REL = ".local/account.json";
export const ACCOUNT_PATH_ENV_VAR = "AZUR_LANE_ACCOUNT_PATH";

/**
 * Personal data lives at `.local/account.json` (gitignored) unless
 * AZUR_LANE_ACCOUNT_PATH overrides it.
 */
export function resolveAccountPath(
  projectRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = env[ACCOUNT_PATH_ENV_VAR];
  if (override !== undefined && override.trim() !== "") {
    return resolve(override.trim());
  }
  return resolve(projectRoot, DEFAULT_ACCOUNT_PATH_REL);
}
