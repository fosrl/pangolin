// Guards the two hand-written Drizzle schemas against drifting apart: the
// SQLite to PostgreSQL migration relies on them describing the same data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadDrizzleCatalog } from "./catalog";
import { compareCatalogs } from "./compare";
import { PARITY_EXCEPTIONS } from "./parityExceptions";
import { resolveKind } from "./typePairs";
import type { Difference } from "./types";

const pg = loadDrizzleCatalog("pg");
const sqlite = loadDrizzleCatalog("sqlite");

function key({ kind, table, column, detail }: Difference): string {
    return JSON.stringify([kind, table, column, detail]);
}

function unexplained(
    differences: Difference[],
    exceptions: Difference[]
): Difference[] {
    const known = new Set(exceptions.map(key));
    return differences.filter((difference) => !known.has(key(difference)));
}

function sharedTables(): string[] {
    return [...pg.keys()].filter((name) => sqlite.has(name));
}

function column(dialect: typeof pg, table: string, name: string) {
    return dialect.get(table)?.columns.find((entry) => entry.name === name);
}

test("every difference in the real schemas is a documented exception", () => {
    assert.deepEqual(
        unexplained(compareCatalogs(pg, sqlite), PARITY_EXCEPTIONS),
        []
    );
});

test("every documented exception still exists", () => {
    assert.deepEqual(
        unexplained(PARITY_EXCEPTIONS, compareCatalogs(pg, sqlite)),
        []
    );
});

test("every documented exception carries a reason", () => {
    for (const exception of PARITY_EXCEPTIONS) {
        assert.ok(exception.reason.length > 0, key(exception));
    }
});

test("columns that only PostgreSQL has may stay empty", () => {
    const pgOnly = PARITY_EXCEPTIONS.filter(
        ({ kind }) => kind === "columnOnlyPg"
    );
    assert.ok(pgOnly.length > 0);
    for (const { table, column: name } of pgOnly) {
        const { notNull, hasDefault } = column(pg, table, name!)!;
        assert.deepEqual(
            { table, name, notNull, hasDefault },
            { table, name, notNull: false, hasDefault: false }
        );
    }
});

test("both catalogs are non-empty and share every table that is not an exception", () => {
    const oneSided = new Set(
        PARITY_EXCEPTIONS.filter(
            ({ kind }) => kind === "tableOnlyPg" || kind === "tableOnlySqlite"
        ).map(({ table }) => table)
    );
    assert.ok(pg.size > 0);
    assert.ok(sqlite.size > 0);
    assert.deepEqual(
        [...pg.keys()].filter((name) => !oneSided.has(name)).sort(),
        [...sqlite.keys()].filter((name) => !oneSided.has(name)).sort()
    );
});

test("every type pair occurring in the real schemas is registered", () => {
    const unknown: string[] = [];
    let checked = 0;
    for (const table of sharedTables()) {
        for (const { name, type } of pg.get(table)!.columns) {
            const other = column(sqlite, table, name);
            if (!other) {
                continue;
            }
            checked++;
            if (!resolveKind(type, other.type)) {
                unknown.push(`${table}.${name}: ${type} -> ${other.type}`);
            }
        }
    }
    assert.ok(checked > 0);
    assert.deepEqual(unknown, []);
});

test("keeps the predicate of a partial unique index", () => {
    for (const catalog of [pg, sqlite]) {
        const partial = catalog
            .get("virtualApiKeys")!
            .uniques.filter((unique) => unique.where);
        assert.deepEqual(partial, [
            {
                columns: ["orgId", "userId"],
                where: `"virtualApiKeys"."kind" = 'user'`
            }
        ]);
    }
});

test("reads column uniques, unique constraints and unique indexes", () => {
    for (const catalog of [pg, sqlite]) {
        assert.deepEqual(catalog.get("certificates")!.uniques, [
            { columns: ["domain"] }
        ]);
        assert.deepEqual(catalog.get("siteLabels")!.uniques, [
            { columns: ["siteId", "labelId"] }
        ]);
        assert.deepEqual(catalog.get("userOrgs")!.uniques, [
            { columns: ["userId", "orgId"] }
        ]);
    }
});

test("reads single and composite primary keys", () => {
    for (const catalog of [pg, sqlite]) {
        assert.deepEqual(catalog.get("orgs")!.primaryKey, ["orgId"]);
        assert.deepEqual(catalog.get("virtualApiKeyResources")!.primaryKey, [
            "virtualApiKeyId",
            "resourceId"
        ]);
    }
});

test("reads foreign keys with their target", () => {
    for (const catalog of [pg, sqlite]) {
        assert.deepEqual(catalog.get("virtualApiKeyResources")!.foreignKeys, [
            {
                columns: ["virtualApiKeyId"],
                refTable: "virtualApiKeys",
                refColumns: ["virtualApiKeyId"]
            },
            {
                columns: ["resourceId"],
                refTable: "resources",
                refColumns: ["resourceId"]
            }
        ]);
    }
});

test("reads column metadata", () => {
    assert.deepEqual(column(pg, "certificates", "certId"), {
        name: "certId",
        type: "PgSerial",
        notNull: true,
        hasDefault: true,
        autoIncrement: true
    });
    assert.deepEqual(column(sqlite, "certificates", "certId"), {
        name: "certId",
        type: "SQLiteInteger",
        notNull: true,
        hasDefault: true,
        autoIncrement: true
    });
    assert.equal(column(pg, "certificates", "domain")!.maxLength, 255);
});
