import { toIsoTimestamp } from "./dates.ts";
import { AccountError } from "./errors.ts";
import type { MasterData, MasterShipView } from "./master.ts";
import {
  emptyAccount,
  skillField,
  type AccountDocument,
  type DockShip,
  type FieldChange,
  type HistoryEntry,
  type SkillProgress,
} from "./schemas.ts";
import type { AccountStorage } from "./storage.ts";

export interface AccountServiceDeps {
  readonly storage: AccountStorage;
  readonly master: MasterData;
  /** Injected so tests are deterministic. */
  readonly now: () => Date;
  readonly newId: () => string;
}

/** What the user observed in-game, as entered. */
export interface ObservedProgress {
  readonly level: number | null;
  readonly skills: readonly SkillProgress[];
  readonly observedAt: Date;
}

export interface ChangeResult {
  readonly changed: boolean;
  readonly changes: readonly FieldChange[];
  readonly entry: DockShip;
}

export class AccountService {
  readonly #storage: AccountStorage;
  readonly #master: MasterData;
  readonly #now: () => Date;
  readonly #newId: () => string;

  constructor(deps: AccountServiceDeps) {
    this.#storage = deps.storage;
    this.#master = deps.master;
    this.#now = deps.now;
    this.#newId = deps.newId;
  }

  get location(): string {
    return this.#storage.location;
  }

  /** Creates an empty account. Never overwrites an existing one. */
  async init(): Promise<{ created: boolean; location: string }> {
    if (await this.#storage.exists()) {
      return { created: false, location: this.#storage.location };
    }
    await this.#storage.save(emptyAccount(toIsoTimestamp(this.#now())));
    return { created: true, location: this.#storage.location };
  }

  async load(): Promise<AccountDocument> {
    return this.#storage.load();
  }

  async list(): Promise<readonly DockShip[]> {
    const doc = await this.#storage.load();
    return doc.ships;
  }

  async get(shipId: string): Promise<DockShip | null> {
    const doc = await this.#storage.load();
    return doc.ships.find((s) => s.shipId === shipId) ?? null;
  }

  /**
   * Resolve a user query to exactly one canonical master ship.
   * Zero matches and ambiguous matches are hard errors — we never guess.
   */
  resolveShip(query: string): MasterShipView {
    const matches = this.#master.searchShips(query);
    if (matches.length === 0) {
      throw new AccountError("ship-not-found", `no master ship matches "${query}".`);
    }
    if (matches.length > 1) {
      const candidates = matches
        .map((m) => `  ${m.id}  ${m.name} (${m.rarity}, ${m.hullType})`)
        .join("\n");
      throw new AccountError(
        "ambiguous-ship",
        `"${query}" matches ${matches.length} ships. Re-run with a canonical id:\n${candidates}`,
      );
    }
    return matches[0]!;
  }

  async addShip(shipId: string, progress: ObservedProgress): Promise<ChangeResult> {
    const doc = await this.#storage.load();
    const ship = this.#requireMasterShip(shipId);

    if (doc.ships.some((s) => s.shipId === shipId)) {
      throw new AccountError(
        "ship-already-in-dock",
        `${ship.name} (${shipId}) is already in your Dock. Use \`edit\` to change values or \`confirm\` to reconfirm them.`,
      );
    }

    validateProgress(ship, progress);

    const nowIso = toIsoTimestamp(this.#now());
    const observedIso = toIsoTimestamp(progress.observedAt);
    const skills = sortSkills(progress.skills);

    // The "added" entry records the initial values as changes from nothing.
    const changes: FieldChange[] = [];
    if (progress.level !== null) changes.push({ field: "level", from: null, to: progress.level });
    for (const s of skills) {
      changes.push({ field: skillField(s.skillId), from: null, to: s.level });
    }

    const entry: DockShip = {
      recordId: this.#newId(),
      shipId,
      level: progress.level,
      skills,
      addedAt: nowIso,
      observedAt: observedIso,
      recordedAt: nowIso,
      lastConfirmedAt: null,
      history: [
        {
          entryId: this.#newId(),
          kind: "added",
          observedAt: observedIso,
          recordedAt: nowIso,
          changes,
        },
      ],
    };

    await this.#save(doc, [...doc.ships, entry]);
    return { changed: true, changes, entry };
  }

  /**
   * Record newly observed values. If nothing actually changed, NOTHING is
   * written and `changed` is false — the caller should tell the user to use
   * `confirm` rather than fabricating an update.
   */
  async updateShip(shipId: string, progress: ObservedProgress): Promise<ChangeResult> {
    const doc = await this.#storage.load();
    const existing = this.#requireDockShip(doc, shipId);
    const ship = this.#requireMasterShip(shipId);

    validateProgress(ship, progress);

    const skills = sortSkills(progress.skills);
    const changes = diffProgress(existing, { level: progress.level, skills });

    if (changes.length === 0) {
      return { changed: false, changes: [], entry: existing };
    }

    const nowIso = toIsoTimestamp(this.#now());
    const observedIso = toIsoTimestamp(progress.observedAt);

    const updated: DockShip = {
      ...existing,
      level: progress.level,
      skills,
      observedAt: observedIso,
      recordedAt: nowIso,
      history: [
        ...existing.history,
        {
          entryId: this.#newId(),
          kind: "updated",
          observedAt: observedIso,
          recordedAt: nowIso,
          changes,
        },
      ],
    };

    await this.#save(
      doc,
      doc.ships.map((s) => (s.shipId === shipId ? updated : s)),
    );
    return { changed: true, changes, entry: updated };
  }

  /**
   * Reconfirm that the saved values are still correct. Values are untouched;
   * only `observedAt`, `recordedAt` and `lastConfirmedAt` move, and a
   * `confirmed` history entry with NO changes is appended.
   */
  async confirmShip(shipId: string, observedAt: Date): Promise<DockShip> {
    const doc = await this.#storage.load();
    const existing = this.#requireDockShip(doc, shipId);

    const nowIso = toIsoTimestamp(this.#now());
    const observedIso = toIsoTimestamp(observedAt);

    const confirmed: DockShip = {
      ...existing,
      observedAt: observedIso,
      recordedAt: nowIso,
      lastConfirmedAt: nowIso,
      history: [
        ...existing.history,
        {
          entryId: this.#newId(),
          kind: "confirmed",
          observedAt: observedIso,
          recordedAt: nowIso,
          changes: [],
        },
      ],
    };

    await this.#save(
      doc,
      doc.ships.map((s) => (s.shipId === shipId ? confirmed : s)),
    );
    return confirmed;
  }

  /** Master ship must exist to ADD or EDIT — but never to LOAD or SHOW. */
  #requireMasterShip(shipId: string): MasterShipView {
    const ship = this.#master.getShip(shipId);
    if (!ship) {
      throw new AccountError(
        "ship-not-found",
        `ship ${shipId} is not present in current master data.`,
      );
    }
    return ship;
  }

  #requireDockShip(doc: AccountDocument, shipId: string): DockShip {
    const entry = doc.ships.find((s) => s.shipId === shipId);
    if (!entry) {
      throw new AccountError(
        "ship-not-in-dock",
        `ship ${shipId} is not in your Dock. Use \`add\` first.`,
      );
    }
    return entry;
  }

  async #save(doc: AccountDocument, ships: readonly DockShip[]): Promise<void> {
    // Deterministic ship ordering, independent of insertion order.
    const sorted = [...ships].sort((a, b) => a.shipId.localeCompare(b.shipId));
    await this.#storage.save({ ...doc, ships: sorted });
  }
}

function sortSkills(skills: readonly SkillProgress[]): SkillProgress[] {
  return [...skills].sort((a, b) => a.skillId.localeCompare(b.skillId));
}

export function validateProgress(ship: MasterShipView, progress: ObservedProgress): void {
  if (progress.level !== null && (!Number.isInteger(progress.level) || progress.level < 1)) {
    throw new AccountError(
      "invalid-level",
      `ship level must be a positive integer, got ${progress.level}.`,
    );
  }

  const byId = new Map(ship.skills.map((s) => [s.id, s]));
  const seen = new Set<string>();

  for (const entered of progress.skills) {
    const skill = byId.get(entered.skillId);
    if (!skill) {
      throw new AccountError(
        "skill-not-on-ship",
        `skill ${entered.skillId} is not one of ${ship.name}'s skills ` +
          `(${ship.skills.map((s) => s.id).join(", ") || "none"}).`,
      );
    }
    if (seen.has(entered.skillId)) {
      throw new AccountError(
        "skill-not-on-ship",
        `skill ${entered.skillId} was given twice for ${ship.name}.`,
      );
    }
    seen.add(entered.skillId);

    if (!Number.isInteger(entered.level) || entered.level < 1) {
      throw new AccountError(
        "invalid-level",
        `skill level for ${skill.name} must be a positive integer, got ${entered.level}.`,
      );
    }
    // Master defines maxLevel for every ship-attached skill; honour it when it
    // is meaningful (>= 1) and fall back to "any positive integer" if it is not.
    if (skill.maxLevel >= 1 && entered.level > skill.maxLevel) {
      throw new AccountError(
        "invalid-level",
        `skill level for ${skill.name} must be between 1 and ${skill.maxLevel}, got ${entered.level}.`,
      );
    }
  }
}

export function diffProgress(
  previous: Pick<DockShip, "level" | "skills">,
  next: { level: number | null; skills: readonly SkillProgress[] },
): FieldChange[] {
  const changes: FieldChange[] = [];

  if (previous.level !== next.level) {
    changes.push({ field: "level", from: previous.level, to: next.level });
  }

  const prevSkills = new Map(previous.skills.map((s) => [s.skillId, s.level]));
  const nextSkills = new Map(next.skills.map((s) => [s.skillId, s.level]));
  const ids = [...new Set([...prevSkills.keys(), ...nextSkills.keys()])].sort((a, b) =>
    a.localeCompare(b),
  );

  for (const id of ids) {
    const from = prevSkills.get(id) ?? null;
    const to = nextSkills.get(id) ?? null;
    if (from !== to) changes.push({ field: skillField(id), from, to });
  }

  return changes;
}

export function describeHistoryEntry(entry: HistoryEntry): string {
  if (entry.kind === "confirmed") return "confirmed unchanged";
  if (entry.changes.length === 0) return entry.kind;
  const parts = entry.changes.map(
    (c) => `${c.field} ${c.from === null ? "—" : c.from} → ${c.to === null ? "—" : c.to}`,
  );
  return `${entry.kind}: ${parts.join(", ")}`;
}
