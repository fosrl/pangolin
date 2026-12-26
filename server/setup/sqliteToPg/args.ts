// The command line: its options, their help text and the parser.
import { parseDropRule, type DropRule } from "./exclusions";

export type Options = {
    sqlitePath: string;
    pgUrl: string;
    batchSize: number;
    skipTables: string[];
    acceptLoss: string[];
    dropRows: DropRule[];
    allowLoggedValues: boolean;
    truncate: boolean;
    dryRun: boolean;
};

export const HELP = `Copies the data of a Pangolin SQLite database into PostgreSQL.

Usage: node dist/migrate-sqlite-to-pg.mjs --sqlite <file> [options]

The target has to be freshly made by the same Pangolin version: run
dist/migrations.mjs against an empty database first. Tables or columns beyond
that schema stop the run. Stop Pangolin and work on a copy of the file. Never
point the tool at the database file a running Pangolin uses, not even for a dry
run.

The values of the rows must not reach the PostgreSQL server log. As a superuser
the tool turns off, for its session, the logging of statements, of their
parameters and of rejected rows. Another user gets a warning, because a rejected
row can then appear there with its values, and the run stops if the server is
set to log statements that succeed. Extensions such as auto_explain or pgaudit
log on their own and are not covered. Connect directly, not through a pooler in
transaction mode.

  --sqlite <file>         SQLite database, opened read only (required)
  --pg <url>              PostgreSQL connection string. It shows up in the
                          process list: prefer the environment variable
                          POSTGRES_CONNECTION_STRING. Without sslmode in the
                          connection string the transfer is not encrypted
  --batch-size <rows>     rows per transaction (default 5000)
  --skip-table <table>    do not copy this table (repeatable)
  --accept-loss <name>    leave out data of a table or table.column that only
                          the source has (repeatable)
  --drop-rows <table>:<CODE>
                          leave out the rows of a table that a data check
                          reports under CODE (repeatable). This can remove rows
                          that restrict access, such as blocking rules: look at
                          them first
  --allow-logged-values   copy although the server log receives the values of
                          the rows, password hashes and keys among them
  --truncate              empty the target tables before the copy
  --dry-run               check and count only, write nothing
  --help                  show this text

Exit codes: 0 done, 1 row counts differ after the copy, 2 a check failed and
nothing was written, 3 runtime error or interrupted, 64 wrong usage.
`;

export class UsageError extends Error {
    name = "UsageError";
}

const SINGLE = ["--sqlite", "--pg", "--batch-size"];
const REPEATABLE = ["--skip-table", "--accept-loss", "--drop-rows"];
const FLAGS = ["--allow-logged-values", "--truncate", "--dry-run"];

// A message never quotes an argument that is not a plain option name: any
// other one may be a misplaced connection string.
function readArgs(argv: string[]): Map<string, string[]> {
    const given = new Map<string, string[]>();
    for (let index = 0; index < argv.length; index++) {
        const argument = argv[index];
        const equals = argument.indexOf("=");
        const name = equals < 0 ? argument : argument.slice(0, equals);
        let value = equals < 0 ? undefined : argument.slice(equals + 1);
        const flag = FLAGS.includes(name);
        if (!flag && !SINGLE.includes(name) && !REPEATABLE.includes(name)) {
            throw new UsageError(
                /^--[a-z-]+$/.test(name)
                    ? `unknown option ${name}`
                    : `unexpected argument number ${index + 1}`
            );
        }
        if (given.has(name) && !REPEATABLE.includes(name)) {
            throw new UsageError(`${name} is given more than once`);
        }
        if (flag) {
            if (value !== undefined) {
                throw new UsageError(`${name} takes no value`);
            }
            value = "";
        } else {
            value ??= argv[++index];
            if (!value || value.startsWith("--")) {
                throw new UsageError(`${name} needs a value`);
            }
        }
        given.set(name, [...(given.get(name) ?? []), value]);
    }
    return given;
}

function dropRule(value: string): DropRule {
    try {
        return parseDropRule(value);
    } catch (error) {
        const { message } = error as Error;
        throw new UsageError(message.replace(value, "<value>"));
    }
}

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv): Options {
    const given = readArgs(argv);
    const sqlitePath = given.get("--sqlite")?.[0];
    if (!sqlitePath) {
        throw new UsageError("--sqlite <file> is required");
    }
    const pgUrl = given.get("--pg")?.[0] ?? env.POSTGRES_CONNECTION_STRING;
    if (!pgUrl) {
        throw new UsageError(
            "a connection string is required: set POSTGRES_CONNECTION_STRING or use --pg"
        );
    }
    const size = given.get("--batch-size")?.[0] ?? "5000";
    if (!/^[1-9]\d*$/.test(size) || !Number.isSafeInteger(Number(size))) {
        throw new UsageError("--batch-size needs a positive integer");
    }
    return {
        sqlitePath,
        pgUrl,
        batchSize: Number(size),
        skipTables: given.get("--skip-table") ?? [],
        acceptLoss: given.get("--accept-loss") ?? [],
        dropRows: (given.get("--drop-rows") ?? []).map(dropRule),
        allowLoggedValues: given.has("--allow-logged-values"),
        truncate: given.has("--truncate"),
        dryRun: given.has("--dry-run")
    };
}
