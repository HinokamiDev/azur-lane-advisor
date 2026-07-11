import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { lookup, type LookupEntity } from "../src/normalization/lookup.ts";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");

const args = process.argv.slice(2);
if (args.length < 2) {
  usage();
  process.exit(2);
}

const validEntities = new Set(["ship", "equipment", "skill", "augment"]);

let entity: LookupEntity;
let query: string;

if (args[0] === "id") {
  if (args.length < 3) {
    usage();
    process.exit(2);
  }
  if (!validEntities.has(args[1] ?? "")) {
    process.stderr.write(`unknown entity type: ${args[1]}\n`);
    process.exit(2);
  }
  entity = args[1] as LookupEntity;
  query = args[2] as string;
} else {
  if (!validEntities.has(args[0] ?? "")) {
    process.stderr.write(`unknown entity type: ${args[0]}\n`);
    process.exit(2);
  }
  entity = args[0] as LookupEntity;
  query = args[1] as string;
}

try {
  const result = lookup(projectRoot, entity, query);
  if (result.matches.length === 0) {
    process.stdout.write(
      JSON.stringify({ query: result.query, entity, matches: [], ambiguous: false }, null, 2) + "\n",
    );
    process.exit(1);
  }
  if (result.ambiguous) {
    process.stdout.write(
      JSON.stringify(
        {
          query: result.query,
          entity,
          ambiguous: true,
          matchCount: result.matches.length,
          summary: result.matches.map((m) => ({
            id: m.record.id,
            matchedVia: m.matchedVia,
            name: matchName(m.record),
          })),
        },
        null,
        2,
      ) + "\n",
    );
    process.exit(1);
  }
  const only = result.matches[0]!;
  process.stdout.write(
    JSON.stringify(
      {
        query: result.query,
        entity,
        matchedVia: only.matchedVia,
        record: only.record,
      },
      null,
      2,
    ) + "\n",
  );
  process.exit(0);
} catch (err) {
  process.stderr.write(`lookup failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}

function matchName(rec: unknown): string | undefined {
  if (typeof rec !== "object" || rec === null) return undefined;
  const r = rec as Record<string, unknown>;
  const names = r["names"] as Record<string, unknown> | undefined;
  if (names && typeof names["en"] === "string") return names["en"];
  if (typeof r["name"] === "string") return r["name"];
  return undefined;
}

function usage(): void {
  process.stderr.write(
    "Usage:\n" +
      "  npm run data:lookup -- <entity> <name-or-alias>\n" +
      "  npm run data:lookup -- id <entity> <id>\n" +
      "  entity: ship | equipment | skill | augment\n",
  );
}
