// Checks of the source file and the target database before a row is written.
// Messages name tables and counts, never a value from a data row.
import { closeSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import type { Database } from "better-sqlite3";
import type { Client } from "pg";
import semver from "semver";
import { finding, isIgnored, JOURNAL, type Finding } from "./preflight";

// The copy hands the bytes of SQLite to PostgreSQL, which takes them as UTF-8.
export function checkEncoding(db: Database): Finding[] {
    const [row] = db.pragma("encoding") as { encoding: string }[];
    if (row.encoding === "UTF-8") {
        return [];
    }
    return [
        finding(
            "SOURCE_ENCODING",
            "error",
            "",
            "the source is not stored as UTF-8"
        )
    ];
}

// The first bytes of a database file: a magic string, then at 18 and 19 the
// versions needed to write and read it, where 2 stands for WAL.
const HEADER_MAGIC = "SQLite format 3\0";
const HEADER_LENGTH = 20;
const WAL_VERSION = 2;

function fileHeader(path: string): Buffer {
    const header = Buffer.alloc(HEADER_LENGTH);
    const file = openSync(path, "r");
    try {
        return header.subarray(0, readSync(file, header, 0, HEADER_LENGTH, 0));
    } finally {
        closeSync(file);
    }
}

// Read from the header, not asked from SQLite: a WAL database on a read only
// mount cannot be opened at all, so PRAGMA journal_mode would never answer.
export function checkJournalMode(
    path: string,
    readHeader: (path: string) => Buffer = fileHeader
): Finding[] {
    const header = readHeader(path);
    const isDatabase =
        header.length === HEADER_LENGTH &&
        header.toString("latin1", 0, HEADER_MAGIC.length) === HEADER_MAGIC;
    if (!isDatabase || ![header[18], header[19]].includes(WAL_VERSION)) {
        return [];
    }
    return [
        finding(
            "SOURCE_WAL",
            "error",
            "",
            "the source is in WAL mode: stop Pangolin cleanly and switch a copy to journal_mode=DELETE"
        )
    ];
}

function fileSize(path: string): number | undefined {
    return statSync(path, { throwIfNoEntry: false })?.size;
}

// Run this before opening the database, which may otherwise try to recover it.
// SQLite keeps these files next to the file a symlink points to.
export function checkHotJournal(
    path: string,
    sizeOf: (path: string) => number | undefined = fileSize,
    resolvePath: (path: string) => string = realpathSync
): Finding[] {
    const file = resolvePath(path);
    return ["-journal", "-wal"]
        .filter((suffix) => (sizeOf(file + suffix) ?? 0) > 0)
        .map((suffix) =>
            finding(
                "SOURCE_HOT_JOURNAL",
                "error",
                "",
                `a non-empty ${suffix} file lies next to the source: stop Pangolin cleanly and copy again`
            )
        );
}

// integrity_check stops reporting after this many problems
const INTEGRITY_LIMIT = 100;

export function checkIntegrity(db: Database): Finding[] {
    let problems: number;
    try {
        const rows = db.pragma("integrity_check") as {
            integrity_check: string;
        }[];
        problems = rows.filter((row) => row.integrity_check !== "ok").length;
    } catch (error) {
        const { code } = error as { code?: unknown };
        if (!String(code).startsWith("SQLITE_CORRUPT")) {
            throw error;
        }
        problems = 1;
    }
    if (problems === 0) {
        return [];
    }
    // the report of SQLite itself may quote data, so only its size is kept
    return [
        finding(
            "SOURCE_INTEGRITY",
            "error",
            "",
            `PRAGMA integrity_check reports ${problems >= INTEGRITY_LIMIT ? "at least " : ""}${problems} problems`,
            { count: problems }
        )
    ];
}

// The copy pages by rowid, so every copied table needs one.
export function checkWithoutRowid(
    db: Database,
    tables: Iterable<string>
): Finding[] {
    const rows = db
        .prepare(
            `SELECT name FROM pragma_table_list
             WHERE schema = 'main' AND type = 'table' AND wr = 1`
        )
        .all() as { name: string }[];
    const copied = new Set(tables);
    return rows
        .filter(({ name }) => copied.has(name))
        .map(({ name }) =>
            finding(
                "SOURCE_WITHOUT_ROWID",
                "error",
                name,
                `${name} is a WITHOUT ROWID table`
            )
        );
}

// Pangolin's own setup writes the journal, so it proves the schema was set up,
// and its newest entry says which version Pangolin will take the data for.
export async function checkTargetJournal(
    client: Client,
    appVersion: string
): Promise<Finding[]> {
    const table = await client.query(
        `SELECT to_regclass('public."${JOURNAL}"') IS NOT NULL AS found`
    );
    let versions: string[] = [];
    if (table.rows[0].found) {
        const entries = await client.query(
            `SELECT version FROM public."${JOURNAL}"`
        );
        versions = entries.rows.map(({ version }) => version);
    }
    if (versions.length === 0) {
        return [
            finding(
                "TARGET_NO_JOURNAL",
                "error",
                JOURNAL,
                "the target has no migration journal: run the migrations of the PostgreSQL image first"
            )
        ];
    }
    const matches =
        versions.every((version) => semver.valid(version)) &&
        semver.eq(versions.sort(semver.rcompare)[0], appVersion);
    if (matches) {
        return [];
    }
    return [
        finding(
            "TARGET_VERSION",
            "error",
            JOURNAL,
            `the target was not set up by version ${appVersion}: create an empty database and run the migrations of the PostgreSQL image of that version`
        )
    ];
}

export function checkTargetEmpty(
    counts: Map<string, number>,
    truncate: boolean
): Finding[] {
    return [...counts]
        .filter(([table, count]) => count > 0 && !isIgnored(table))
        .map(([table, count]) =>
            finding(
                "TARGET_NOT_EMPTY",
                truncate ? "warning" : "error",
                table,
                `target table ${table} holds ${count} rows` +
                    (truncate ? ", they get truncated" : " (--truncate)"),
                { count }
            )
        );
}
