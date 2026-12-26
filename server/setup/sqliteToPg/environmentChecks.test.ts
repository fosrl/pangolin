import { test } from "node:test";
import assert from "node:assert/strict";
import type { Database } from "better-sqlite3";
import type { Client } from "pg";
import {
    checkEncoding,
    checkHotJournal,
    checkIntegrity,
    checkJournalMode,
    checkTargetEmpty,
    checkTargetJournal,
    checkWithoutRowid
} from "./environmentChecks";
import type { Finding } from "./preflight";

function codes(findings: Finding[]) {
    return findings.map(({ code, severity, table, column }) => ({
        code,
        severity,
        table,
        ...(column !== undefined && { column })
    }));
}

test("an encoding other than UTF-8 is SOURCE_ENCODING", () => {
    const answering = (encoding: string) => source([{ encoding }]);
    assert.deepEqual(checkEncoding(answering("UTF-8")), []);
    for (const encoding of ["UTF-16le", "UTF-16be"]) {
        assert.deepEqual(codes(checkEncoding(answering(encoding))), [
            { code: "SOURCE_ENCODING", severity: "error", table: "" }
        ]);
    }
});

// Answers every statement and pragma with the given rows.
function source(rows: unknown[] | Error): Database {
    const answer = () => {
        if (rows instanceof Error) {
            throw rows;
        }
        return rows;
    };
    return {
        pragma: answer,
        prepare: () => ({ all: answer })
    } as unknown as Database;
}

test("a header that says WAL is SOURCE_WAL", () => {
    const header = (write: number, read: number, magic = "SQLite format 3") => {
        const bytes = Buffer.alloc(20);
        bytes.write(`${magic}\0`, "latin1");
        bytes[18] = write;
        bytes[19] = read;
        return bytes;
    };
    const check = (bytes: Buffer) =>
        codes(checkJournalMode("/data/db.sqlite", () => bytes));
    const wal = [{ code: "SOURCE_WAL", severity: "error", table: "" }];
    assert.deepEqual(check(header(2, 2)), wal);
    assert.deepEqual(check(header(2, 1)), wal);
    assert.deepEqual(check(header(1, 2)), wal);
    assert.deepEqual(check(header(1, 1)), []);
    // not a database: opening it reports that
    assert.deepEqual(check(header(2, 2, "SQLite format 4")), []);
    assert.deepEqual(check(Buffer.alloc(0)), []);
});

test("non empty wal file is SOURCE_HOT_JOURNAL", () => {
    const check = (sizes: Record<string, number>) =>
        codes(
            checkHotJournal(
                "/data/db.sqlite",
                (path) => sizes[path],
                (path) => path
            )
        );
    const hot = [{ code: "SOURCE_HOT_JOURNAL", severity: "error", table: "" }];
    assert.deepEqual(check({ "/data/db.sqlite-wal": 1 }), hot);
    assert.deepEqual(check({ "/data/db.sqlite-journal": 512 }), hot);
    assert.deepEqual(check({ "/data/db.sqlite-wal": 0 }), []);
    assert.deepEqual(check({}), []);
});

test("journal files are looked for next to the file behind a symlink", () => {
    const findings = checkHotJournal(
        "/link/db.sqlite",
        (path) => (path === "/data/real.sqlite-wal" ? 1 : undefined),
        (path) => (path === "/link/db.sqlite" ? "/data/real.sqlite" : path)
    );
    assert.deepEqual(codes(findings), [
        { code: "SOURCE_HOT_JOURNAL", severity: "error", table: "" }
    ]);
});

test("a capped integrity report says at least", () => {
    const message = (problems: number) =>
        checkIntegrity(
            source(Array(problems).fill({ integrity_check: "broken" }))
        )[0].message;
    assert.match(message(99), /reports 99 problems/);
    assert.match(message(100), /reports at least 100 problems/);
});

test("integrity problems are counted but never quoted", () => {
    const check = (rows: unknown[] | Error) => checkIntegrity(source(rows));
    assert.deepEqual(check([{ integrity_check: "ok" }]), []);
    const findings = check([
        { integrity_check: "SECRET1" },
        { integrity_check: "SECRET2" }
    ]);
    assert.deepEqual(codes(findings), [
        { code: "SOURCE_INTEGRITY", severity: "error", table: "" }
    ]);
    assert.equal(findings[0].count, 2);
    assert.doesNotMatch(findings[0].message, /SECRET/);

    const corrupt = Object.assign(new Error("SECRET3"), {
        code: "SQLITE_CORRUPT"
    });
    assert.equal(check(corrupt)[0].code, "SOURCE_INTEGRITY");
    assert.doesNotMatch(check(corrupt)[0].message, /SECRET/);
    assert.throws(() => check(new Error("disk I/O error")), /disk I\/O/);
});

test("a copied table without rowid is SOURCE_WITHOUT_ROWID", () => {
    const db = source([{ name: "a" }, { name: "other" }]);
    assert.deepEqual(codes(checkWithoutRowid(db, ["a", "b"])), [
        { code: "SOURCE_WITHOUT_ROWID", severity: "error", table: "a" }
    ]);
});

function target(...results: unknown[][]): Client {
    return {
        query: async () => ({ rows: results.shift() })
    } as unknown as Client;
}

test("a target without its migration journal is TARGET_NO_JOURNAL", async () => {
    const missing = [
        {
            code: "TARGET_NO_JOURNAL",
            severity: "error",
            table: "versionMigrations"
        }
    ];
    assert.deepEqual(
        codes(await checkTargetJournal(target([{ found: false }]), "1.29.0")),
        missing
    );
    assert.deepEqual(
        codes(
            await checkTargetJournal(target([{ found: true }], []), "1.29.0")
        ),
        missing
    );
});

test("only a target set up by the version of the tool passes", async () => {
    const check = async (...versions: string[]) =>
        codes(
            await checkTargetJournal(
                target(
                    [{ found: true }],
                    versions.map((version) => ({ version }))
                ),
                "1.29.0"
            )
        );
    const other = [
        {
            code: "TARGET_VERSION",
            severity: "error",
            table: "versionMigrations"
        }
    ];
    assert.deepEqual(await check("1.29.0"), []);
    // the newest entry counts, whatever the order of the rows
    assert.deepEqual(await check("1.29.0", "1.9.0"), []);
    assert.deepEqual(await check("1.28.2"), other);
    assert.deepEqual(await check("1.29.0", "1.29.1"), other);
    assert.deepEqual(await check("1.29.0-rc.0"), other);
    assert.deepEqual(await check("not a version"), other);
});

test("target rows are TARGET_NOT_EMPTY unless they get truncated", () => {
    const counts = new Map([
        ["versionMigrations", 1],
        ["a", 3],
        ["b", 0]
    ]);
    const findings = checkTargetEmpty(counts, false);
    assert.deepEqual(codes(findings), [
        { code: "TARGET_NOT_EMPTY", severity: "error", table: "a" }
    ]);
    assert.equal(findings[0].count, 3);
    assert.equal(checkTargetEmpty(counts, true)[0].severity, "warning");
});
