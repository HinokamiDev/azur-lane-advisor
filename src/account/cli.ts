import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { formatTimestamp, parseObservationDate, toIsoTimestamp } from "./dates.ts";
import { AccountError } from "./errors.ts";
import { JsonFileAccountStorage } from "./json-file-storage.ts";
import { loadMasterData, type MasterData, type MasterShipView } from "./master.ts";
import {
  AccountService,
  describeHistoryEntry,
  type ObservedProgress,
  type ReviewSessionSummary,
} from "./service.ts";
import { ACCOUNT_PATH_ENV_VAR, resolveAccountPath } from "./storage.ts";
import type { DockShip, SkillProgress } from "./schemas.ts";

const USAGE = `Personal Dock tracker — manually observed, last-known state. Not a live game connection.

Usage:
  npm run account -- init                 create an empty local account file
  npm run account -- add "Belfast"        add a ship to your Dock (then prompts like edit)
  npm run account -- edit "Belfast"       record newly observed level / skill levels
  npm run account -- show "Belfast"       show last-known state and recent history
  npm run account -- list                 list every ship in your Dock
  npm run account -- confirm "Belfast"    reconfirm values are still correct (no change)

  npm run account -- review start         begin one manual pass through your Dock
  npm run account -- review status        progress of the active pass
  npm run account -- review finish        close the active pass and summarise it

While a review session is active, add/edit/confirm are recorded against it.

A ship may be given by name, alias, or canonical id. If a name is ambiguous
(e.g. "Enterprise"), the candidates are listed and a canonical id is required.

Dates: empty = now, "2026-07-11" = that day at 00:00 UTC, or any ISO date/time.
Stored at ${ACCOUNT_PATH_ENV_VAR} if set, otherwise .local/account.json (gitignored).
`;

export interface CliIo {
  readonly out: (s: string) => void;
  readonly err: (s: string) => void;
}

const defaultIo: CliIo = {
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
};

interface Prompter {
  ask(question: string): Promise<string>;
  close(): void;
}

/**
 * Line reader built on readline's async iterator rather than `rl.question()`.
 *
 * `question()` registers a one-shot listener and applies no backpressure, so
 * when stdin is a pipe (scripted input, smoke tests) readline emits every
 * buffered line at once and all but the first are dropped — the next question
 * then waits forever. The async iterator paces the stream correctly, and works
 * for an interactive TTY too.
 *
 * If input ends early, `ask` returns "" — which every prompt treats as
 * "keep the current value" / "now".
 */
function createPrompter(io: CliIo): Prompter {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const lines = rl[Symbol.asyncIterator]();
  return {
    async ask(question) {
      io.out(question);
      const next = await lines.next();
      if (next.done === true) {
        io.out("\n");
        return "";
      }
      return next.value;
    },
    close() {
      rl.close();
    },
  };
}

export async function runAccountCli(
  argv: readonly string[],
  projectRoot: string,
  io: CliIo = defaultIo,
): Promise<number> {
  const [command, ...rest] = argv;

  if (command === undefined || command === "help" || command === "--help") {
    io.out(USAGE);
    return command === undefined ? 2 : 0;
  }

  const location = resolveAccountPath(projectRoot);
  const storage = new JsonFileAccountStorage(location);

  try {
    if (command === "init") {
      const service = new AccountService({
        storage,
        master: lazyMaster(projectRoot),
        now: () => new Date(),
        newId: randomUUID,
      });
      const { created } = await service.init();
      io.out(
        created
          ? `Created empty account at ${location}\n`
          : `Account already exists at ${location} — left untouched.\n`,
      );
      return 0;
    }

    const master = loadMasterData(projectRoot);
    const service = new AccountService({
      storage,
      master,
      now: () => new Date(),
      newId: randomUUID,
    });

    switch (command) {
      case "list":
        return await cmdList(service, master, io);
      case "review":
        return await cmdReview(service, master, rest[0], io);
      case "add":
      case "edit":
      case "show":
      case "confirm": {
        const query = rest.join(" ").trim();
        if (query === "") {
          io.err(`\`${command}\` needs a ship, e.g. npm run account -- ${command} "Belfast"\n`);
          return 2;
        }
        if (command === "show") return await cmdShow(service, master, query, io);
        if (command === "confirm") return await cmdConfirm(service, query, io);
        return await cmdAddOrEdit(service, command, query, io);
      }
      default:
        io.err(`unknown command: ${command}\n\n${USAGE}`);
        return 2;
    }
  } catch (err) {
    if (err instanceof AccountError) {
      io.err(`${err.message}\n`);
      return 1;
    }
    io.err(`account command failed: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

/** `init` must work before master data is even needed; don't pay to load it. */
function lazyMaster(projectRoot: string): MasterData {
  let loaded: MasterData | null = null;
  const get = (): MasterData => (loaded ??= loadMasterData(projectRoot));
  return {
    getShip: (id) => get().getShip(id),
    searchShips: (q) => get().searchShips(q),
    getEquipment: (id) => get().getEquipment(id),
    allEquipment: () => get().allEquipment(),
    getShipRecord: (id) => get().getShipRecord(id),
    allShipRecords: () => get().allShipRecords(),
    getSkillRecord: (id) => get().getSkillRecord(id),
    hullTypes: () => get().hullTypes(),
    skillCoverage: () => get().skillCoverage(),
  };
}

async function cmdAddOrEdit(
  service: AccountService,
  command: "add" | "edit",
  query: string,
  io: CliIo,
): Promise<number> {
  const ship = service.resolveShip(query);
  const existing = await service.get(ship.id);

  if (command === "add" && existing !== null) {
    io.err(
      `${ship.name} (${ship.id}) is already in your Dock. ` +
        `Use \`edit\` to change values or \`confirm\` to reconfirm them.\n`,
    );
    return 1;
  }
  if (command === "edit" && existing === null) {
    io.err(`${ship.name} (${ship.id}) is not in your Dock. Use \`add\` first.\n`);
    return 1;
  }

  const prompter = createPrompter(io);
  try {
    io.out(`\n${ship.name}  [${ship.id}]  ${ship.rarity}, ${ship.hullType}, ${ship.faction}\n`);
    io.out(`Press Enter to keep the current value.\n\n`);

    const progress = await promptProgress(prompter, ship, existing, io);

    if (command === "add") {
      const result = await service.addShip(ship.id, progress);
      io.out(`\nAdded ${ship.name} to your Dock.\n`);
      printChanges(result.changes, ship, io);
      printSessionNote(result.sessionId, "changed", io);
      return 0;
    }

    const result = await service.updateShip(ship.id, progress);
    if (!result.changed) {
      io.out(
        `\nNothing changed for ${ship.name}. No update was recorded.\n` +
          `If you checked the game and the values are still correct, run:\n` +
          `  npm run account -- confirm "${ship.name}"\n`,
      );
      // A no-op edit does not mark the ship reviewed — say so, so the user is
      // not misled into thinking this counted as a pass over the ship.
      if ((await service.getActiveReview()) !== null) {
        io.out(`  (not counted as reviewed in the active session)\n`);
      }
      return 0;
    }
    io.out(`\nUpdated ${ship.name}:\n`);
    printChanges(result.changes, ship, io);
    printSessionNote(result.sessionId, "changed", io);
    return 0;
  } finally {
    prompter.close();
  }
}

async function promptProgress(
  prompter: Prompter,
  ship: MasterShipView,
  existing: DockShip | null,
  io: CliIo,
): Promise<ObservedProgress> {
  const currentLevel = existing?.level ?? null;
  const levelAnswer = await prompter.ask(
    `Ship level${currentLevel !== null ? ` [${currentLevel}]` : ""}: `,
  );
  const level = parseLevel(levelAnswer, currentLevel);

  const savedSkills = new Map((existing?.skills ?? []).map((s) => [s.skillId, s.level]));
  const skills: SkillProgress[] = [];

  if (ship.skills.length === 0) {
    io.out(`(master data lists no skills for this ship)\n`);
  }
  for (const skill of ship.skills) {
    const current = savedSkills.get(skill.id) ?? null;
    const answer = await prompter.ask(
      `Skill "${skill.name}" (1-${skill.maxLevel})${current !== null ? ` [${current}]` : ""}: `,
    );
    const value = parseLevel(answer, current);
    if (value !== null) skills.push({ skillId: skill.id, level: value });
  }

  const dateAnswer = await prompter.ask(`Observed at [now]: `);
  const observedAt = parseObservationDate(dateAnswer, new Date());

  return { level, skills, observedAt };
}

/** Empty answer keeps the existing value; "-" clears it. */
function parseLevel(answer: string, current: number | null): number | null {
  const raw = answer.trim();
  if (raw === "") return current;
  if (raw === "-") return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new AccountError(
      "invalid-level",
      `"${raw}" is not a positive integer (use "-" to clear a value).`,
    );
  }
  return n;
}

function printSessionNote(
  sessionId: string | null,
  outcome: "changed" | "confirmed unchanged",
  io: CliIo,
): void {
  if (sessionId === null) return;
  io.out(`  Recorded in review session ${sessionId} as ${outcome}.\n`);
}

function printChanges(
  changes: readonly { field: string; from: number | null; to: number | null }[],
  ship: MasterShipView,
  io: CliIo,
): void {
  if (changes.length === 0) {
    io.out(`  (no values recorded)\n`);
    return;
  }
  const skillNames = new Map(ship.skills.map((s) => [s.id, s.name]));
  for (const c of changes) {
    const label = c.field.startsWith("skill:")
      ? `skill "${skillNames.get(c.field.slice(6)) ?? c.field.slice(6)}"`
      : "level";
    io.out(`  ${label}: ${c.from ?? "—"} → ${c.to ?? "—"}\n`);
  }
}

async function cmdShow(
  service: AccountService,
  master: MasterData,
  query: string,
  io: CliIo,
): Promise<number> {
  // Resolve through master when possible, but fall back to treating the query
  // as a raw stored id so an unresolvable personal record is still viewable.
  let shipId: string;
  let ship: MasterShipView | null;
  try {
    ship = service.resolveShip(query);
    shipId = ship.id;
  } catch (err) {
    if (!(err instanceof AccountError) || err.code !== "ship-not-found") throw err;
    shipId = query;
    ship = null;
  }

  const entry = await service.get(shipId);
  if (entry === null) {
    io.err(`ship "${query}" is not in your Dock.\n`);
    return 1;
  }

  const resolved = ship ?? master.getShip(entry.shipId);
  if (resolved === null) {
    io.out(`UNRESOLVED SHIP  [${entry.shipId}]\n`);
    io.out(`  This ship is not in current master data. The personal record is kept as-is.\n`);
  } else {
    io.out(`${resolved.name}  [${entry.shipId}]  ${resolved.rarity}, ${resolved.hullType}\n`);
  }

  io.out(`  Level:          ${entry.level ?? "—"}\n`);
  io.out(`  Skills:\n`);

  const masterSkills = resolved?.skills ?? [];
  const savedById = new Map(entry.skills.map((s) => [s.skillId, s.level]));
  if (masterSkills.length === 0 && entry.skills.length === 0) {
    io.out(`    (none)\n`);
  }
  for (const skill of masterSkills) {
    const lvl = savedById.get(skill.id);
    io.out(`    ${skill.name} [${skill.id}]: ${lvl ?? "—"} / ${skill.maxLevel}\n`);
    savedById.delete(skill.id);
  }
  // Anything left is stored progress whose skill master can no longer resolve.
  for (const [skillId, lvl] of savedById) {
    io.out(`    UNRESOLVED SKILL [${skillId}]: ${lvl}  (kept, not deleted)\n`);
  }

  io.out(`  Observed at:    ${formatTimestamp(entry.observedAt)}\n`);
  io.out(`  Recorded at:    ${formatTimestamp(entry.recordedAt)}\n`);
  io.out(`  Last confirmed: ${formatTimestamp(entry.lastConfirmedAt)}\n`);
  io.out(`  Added at:       ${formatTimestamp(entry.addedAt)}\n`);

  io.out(`  History (most recent last, ${entry.history.length} total):\n`);
  for (const h of entry.history.slice(-8)) {
    io.out(`    ${formatTimestamp(h.recordedAt)}  ${describeHistoryEntry(h)}\n`);
  }
  return 0;
}

async function cmdList(service: AccountService, master: MasterData, io: CliIo): Promise<number> {
  const ships = await service.list();
  if (ships.length === 0) {
    io.out(`Your Dock is empty. Add a ship with: npm run account -- add "Belfast"\n`);
    return 0;
  }

  const rows = ships.map((entry) => {
    const ship = master.getShip(entry.shipId);
    const skillSummary =
      ship === null
        ? entry.skills.map((s) => String(s.level)).join("/") || "—"
        : ship.skills
            .map((s) => {
              const lvl = entry.skills.find((e) => e.skillId === s.id)?.level;
              return lvl === undefined ? "—" : String(lvl);
            })
            .join("/") || "—";
    return {
      name: ship?.name ?? `UNRESOLVED [${entry.shipId}]`,
      level: entry.level === null ? "—" : String(entry.level),
      skills: skillSummary,
      observed: formatTimestamp(entry.observedAt),
      confirmed: formatTimestamp(entry.lastConfirmedAt),
    };
  });

  const headers = { name: "SHIP", level: "LV", skills: "SKILLS", observed: "OBSERVED", confirmed: "CONFIRMED" };
  const width = (key: keyof typeof headers): number =>
    Math.max(headers[key].length, ...rows.map((r) => r[key].length));
  const w = {
    name: width("name"),
    level: width("level"),
    skills: width("skills"),
    observed: width("observed"),
    confirmed: width("confirmed"),
  };

  const line = (r: typeof headers): string =>
    `${r.name.padEnd(w.name)}  ${r.level.padStart(w.level)}  ${r.skills.padEnd(w.skills)}  ` +
    `${r.observed.padEnd(w.observed)}  ${r.confirmed.padEnd(w.confirmed)}\n`;

  io.out(line(headers));
  for (const r of rows) io.out(line(r));
  io.out(`\n${rows.length} ship${rows.length === 1 ? "" : "s"} in your Dock.\n`);
  return 0;
}

async function cmdConfirm(service: AccountService, query: string, io: CliIo): Promise<number> {
  const ship = service.resolveShip(query);
  const existing = await service.get(ship.id);
  if (existing === null) {
    io.err(`${ship.name} (${ship.id}) is not in your Dock. Use \`add\` first.\n`);
    return 1;
  }

  const prompter = createPrompter(io);
  let observedAt: Date;
  try {
    const answer = await prompter.ask(`Observed at [now]: `);
    observedAt = parseObservationDate(answer, new Date());
  } finally {
    prompter.close();
  }

  const active = await service.getActiveReview();
  const entry = await service.confirmShip(ship.id, observedAt);
  io.out(
    `\nConfirmed ${ship.name} unchanged.\n` +
      `  Level ${entry.level ?? "—"}, ${entry.skills.length} skill level(s) recorded — values untouched.\n` +
      `  Observed at:    ${formatTimestamp(entry.observedAt)}\n` +
      `  Last confirmed: ${formatTimestamp(entry.lastConfirmedAt)}\n`,
  );
  printSessionNote(active?.sessionId ?? null, "confirmed unchanged", io);
  return 0;
}

async function cmdReview(
  service: AccountService,
  master: MasterData,
  sub: string | undefined,
  io: CliIo,
): Promise<number> {
  switch (sub) {
    case "start": {
      const session = await service.startReview();
      io.out(
        `Started review session ${session.sessionId}\n` +
          `  Started at: ${formatTimestamp(session.startedAt)}\n` +
          `  Snapshot:   ${session.snapshotShipIds.length} ship(s) to review\n\n` +
          `add / edit / confirm are now recorded against this session.\n` +
          `Check progress with: npm run account -- review status\n`,
      );
      return 0;
    }
    case "status": {
      const summary = await service.reviewStatus();
      printReviewSummary(summary, master, "Active review session", io);
      return 0;
    }
    case "finish": {
      const summary = await service.finishReview();
      printReviewSummary(summary, master, "Finished review session", io);
      if (!summary.complete) {
        io.out(
          `\nThis session is INCOMPLETE: ${summary.pendingShipIds.length} ship(s) were never reviewed.\n` +
            `They were left exactly as they were — nothing was confirmed or modified on your behalf.\n`,
        );
      }
      return 0;
    }
    default:
      io.err(
        `unknown review subcommand: ${sub ?? "(none)"}\n` +
          `Use: review start | review status | review finish\n`,
      );
      return 2;
  }
}

function printReviewSummary(
  summary: ReviewSessionSummary,
  master: MasterData,
  title: string,
  io: CliIo,
): void {
  const s = summary.session;
  io.out(`${title} ${s.sessionId}\n`);
  io.out(`  Status:              ${s.status}${summary.complete ? " (complete)" : " (incomplete)"}\n`);
  io.out(`  Started at:          ${formatTimestamp(s.startedAt)}\n`);
  if (s.finishedAt !== null) {
    io.out(`  Finished at:         ${formatTimestamp(s.finishedAt)}\n`);
  }
  io.out(`  Ships in snapshot:   ${summary.snapshotCount}\n`);
  io.out(`  Reviewed:            ${summary.reviewedCount}\n`);
  io.out(`    changed:           ${summary.changedCount}\n`);
  io.out(`    confirmed unchanged: ${summary.confirmedCount}\n`);
  if (summary.addedDuringSessionCount > 0) {
    io.out(`  Added during session: ${summary.addedDuringSessionCount}\n`);
  }

  if (summary.reviewedCount > 0) {
    io.out(`  Reviewed ships:\n`);
    for (const r of s.reviewed) {
      const label = r.outcome === "changed" ? "changed  " : "unchanged";
      const added = r.addedDuringSession ? " (added during session)" : "";
      io.out(`    ${label}  ${shipLabel(master, r.shipId)}${added}\n`);
    }
  }

  io.out(`  Not reviewed (${summary.pendingShipIds.length}):\n`);
  if (summary.pendingShipIds.length === 0) {
    io.out(`    (none — every ship in the snapshot was reviewed)\n`);
  }
  for (const id of summary.pendingShipIds) {
    io.out(`    ${shipLabel(master, id)}\n`);
  }
}

/** Names come from CURRENT master data; unresolved ids are shown, never dropped. */
function shipLabel(master: MasterData, shipId: string): string {
  const ship = master.getShip(shipId);
  return ship === null ? `UNRESOLVED [${shipId}]` : `${ship.name} [${shipId}]`;
}

export { toIsoTimestamp };
