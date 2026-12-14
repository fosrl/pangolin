import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import {
    getMigrationBackupRetention,
    pruneMigrationBackups
} from "./backupRetention";

// A temp folder of backup files, removed when the test ends. Only plain files
// are written here; no database is opened.
function makeDir(t: TestContext): string {
    const dir = fs.mkdtempSync(
        path.join(os.tmpdir(), "pangolin-backup-retention-")
    );
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

// Creates the files in order, oldest first, each one minute apart.
function writeBackups(dir: string, names: string[]) {
    const start = Date.now() - names.length * 60_000;
    names.forEach((name, i) => {
        const file = path.join(dir, name);
        fs.writeFileSync(file, "x");
        const time = new Date(start + i * 60_000);
        fs.utimesSync(file, time, time);
    });
}

const remaining = (dir: string) => fs.readdirSync(dir).sort();

test("keeps the current run's backups plus the newest older ones", (t) => {
    const dir = makeDir(t);
    writeBackups(dir, [
        "db_2026-0-11_3-42-57.sqlite", // old 0-based month name
        "db_2026-10-01_22-28-14_v1.24.0.sqlite",
        "db_2026-10-21_21-56-53_v1.25.0.sqlite",
        "db_2026-11-04_21-57-35_v1.26.0.sqlite",
        "db_2026-11-20_07-00-16_v1.27.0.sqlite",
        // made by the current run
        "db_2026-11-21_12-23-04_v1.27.1.sqlite",
        "db_2026-11-21_12-23-05_v1.28.0.sqlite"
    ]);

    const deleted = pruneMigrationBackups(dir, 2, [
        "db_2026-11-21_12-23-04_v1.27.1.sqlite",
        "db_2026-11-21_12-23-05_v1.28.0.sqlite"
    ]);

    assert.deepEqual(deleted.sort(), [
        "db_2026-0-11_3-42-57.sqlite",
        "db_2026-10-01_22-28-14_v1.24.0.sqlite",
        "db_2026-10-21_21-56-53_v1.25.0.sqlite"
    ]);
    assert.deepEqual(remaining(dir), [
        "db_2026-11-04_21-57-35_v1.26.0.sqlite",
        "db_2026-11-20_07-00-16_v1.27.0.sqlite",
        "db_2026-11-21_12-23-04_v1.27.1.sqlite",
        "db_2026-11-21_12-23-05_v1.28.0.sqlite"
    ]);
});

test("never deletes a backup made by the current run, even the oldest", (t) => {
    const dir = makeDir(t);
    writeBackups(dir, [
        "db_2026-11-21_12-23-04_v1.27.1.sqlite",
        "db_2026-11-22_10-00-00_v1.27.2.sqlite",
        "db_2026-11-23_10-00-00_v1.27.3.sqlite"
    ]);

    pruneMigrationBackups(dir, 1, ["db_2026-11-21_12-23-04_v1.27.1.sqlite"]);

    assert.deepEqual(remaining(dir), [
        "db_2026-11-21_12-23-04_v1.27.1.sqlite",
        "db_2026-11-23_10-00-00_v1.27.3.sqlite"
    ]);
});

test("only prunes files named like migration backups", (t) => {
    const dir = makeDir(t);
    writeBackups(dir, [
        "db_manual_cleanup_1776733505.sqlite",
        "notes.txt",
        "db.sqlite",
        "db_2026-11-20_07-00-16_v1.27.0.sqlite",
        "db_2026-11-21_12-23-04_v1.27.1.sqlite"
    ]);
    fs.mkdirSync(path.join(dir, "db_2026-11-01_00-00-00_v1.0.0.sqlite"));

    assert.deepEqual(pruneMigrationBackups(dir, 1), [
        "db_2026-11-20_07-00-16_v1.27.0.sqlite"
    ]);
    assert.ok(
        fs.existsSync(path.join(dir, "db_manual_cleanup_1776733505.sqlite"))
    );
});

test("keep = 0 deletes nothing and a missing folder is not an error", (t) => {
    const dir = makeDir(t);
    writeBackups(dir, [
        "db_2026-11-20_07-00-16_v1.27.0.sqlite",
        "db_2026-11-21_12-23-04_v1.27.1.sqlite"
    ]);

    assert.deepEqual(pruneMigrationBackups(dir, 0), []);
    assert.equal(remaining(dir).length, 2);
    assert.deepEqual(pruneMigrationBackups(path.join(dir, "missing"), 3), []);
});

test("reads MIGRATION_BACKUP_RETENTION, treating invalid values as 0", () => {
    const cases: Array<[string | undefined, number]> = [
        [undefined, 0],
        ["", 0],
        ["  ", 0],
        ["5", 5],
        [" 3 ", 3],
        ["0", 0],
        ["-2", 0],
        ["2.5", 0],
        ["ten", 0]
    ];
    for (const [raw, expected] of cases) {
        const env =
            raw === undefined ? {} : { MIGRATION_BACKUP_RETENTION: raw };
        assert.equal(
            getMigrationBackupRetention(env),
            expected,
            `MIGRATION_BACKUP_RETENTION=${JSON.stringify(raw)}`
        );
    }
});
