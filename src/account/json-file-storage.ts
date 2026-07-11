import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { stringifyDeterministic } from "../normalization/writer.ts";
import { AccountError } from "./errors.ts";
import {
  ACCOUNT_SCHEMA_VERSION,
  AccountDocument,
  AccountEnvelope,
  type AccountDocument as AccountDoc,
} from "./schemas.ts";
import type { AccountStorage } from "./storage.ts";

/** Injectable purely so tests can force a write failure. Defaults to node:fs. */
export interface JsonFileStorageOptions {
  readonly writeFileImpl?: (path: string, contents: string) => Promise<void>;
}

const defaultWriteFile = (path: string, contents: string): Promise<void> =>
  writeFile(path, contents, "utf8");

export class JsonFileAccountStorage implements AccountStorage {
  readonly location: string;
  readonly #writeFile: (path: string, contents: string) => Promise<void>;

  constructor(location: string, options: JsonFileStorageOptions = {}) {
    this.location = location;
    this.#writeFile = options.writeFileImpl ?? defaultWriteFile;
  }

  exists(): Promise<boolean> {
    return Promise.resolve(existsSync(this.location));
  }

  async load(): Promise<AccountDoc> {
    let raw: string;
    try {
      raw = await readFile(this.location, "utf8");
    } catch (cause) {
      throw new AccountError(
        "account-not-found",
        `no account file at ${this.location}. Run \`npm run account -- init\` first.`,
        { cause },
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (cause) {
      throw new AccountError(
        "malformed-account-file",
        `account file at ${this.location} is not valid JSON. It has been left untouched.`,
        { cause },
      );
    }

    // Version first, so an unsupported version reports as such instead of
    // surfacing as a confusing pile of schema errors.
    const envelope = AccountEnvelope.safeParse(parsed);
    if (!envelope.success) {
      throw new AccountError(
        "malformed-account-file",
        `account file at ${this.location} has no numeric schemaVersion.`,
      );
    }
    if (envelope.data.schemaVersion !== ACCOUNT_SCHEMA_VERSION) {
      throw new AccountError(
        "unsupported-schema-version",
        `account file at ${this.location} has schemaVersion ${envelope.data.schemaVersion}, ` +
          `but this build only supports ${ACCOUNT_SCHEMA_VERSION}. No migration is available; ` +
          `the file has been left untouched.`,
      );
    }

    const doc = AccountDocument.safeParse(parsed);
    if (!doc.success) {
      const issues = doc.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ");
      throw new AccountError(
        "malformed-account-file",
        `account file at ${this.location} failed validation — ${issues}. It has been left untouched.`,
      );
    }
    return doc.data;
  }

  /**
   * Atomic write: serialise, write a temp file beside the target, then rename.
   * A failure at any point leaves the previous valid file exactly as it was,
   * because the target is only ever replaced by an atomic rename of a
   * fully-written temp file.
   */
  async save(doc: AccountDoc): Promise<void> {
    const contents = stringifyDeterministic(doc);
    const tmp = `${this.location}.tmp-${process.pid}`;

    try {
      await mkdir(dirname(this.location), { recursive: true });
      await this.#writeFile(tmp, contents);
      await rename(tmp, this.location);
    } catch (cause) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw new AccountError(
        "write-failed",
        `failed to write account file at ${this.location}. Any existing account file is unchanged.`,
        { cause },
      );
    }
  }
}
