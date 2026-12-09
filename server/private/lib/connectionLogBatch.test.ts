/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
    capBuffer,
    insertIsolatingBadRows,
    isPermanentDbError
} from "./connectionLogBatch";

// drizzle puts the pg error (with its SQLSTATE) on `cause`
const fkError = () =>
    Object.assign(new Error("Failed query: insert ..."), {
        cause: { code: "23503" }
    });
const transientError = () =>
    Object.assign(new Error("Failed query: insert ..."), {
        cause: { code: "40P01" }
    });

type Row = { id: number; bad?: boolean };

function makeInsert(opts: { transientOn?: number } = {}) {
    const written: Row[] = [];
    const insert = async (rows: Row[]) => {
        // the bad row is checked first so a batch containing both is split
        if (rows.some((r) => r.bad)) {
            throw fkError();
        }
        if (
            opts.transientOn !== undefined &&
            rows.some((r) => r.id === opts.transientOn)
        ) {
            throw transientError();
        }
        written.push(...rows);
    };
    return { insert, written };
}

test("isPermanentDbError recognises integrity and data errors only", () => {
    assert.equal(isPermanentDbError(fkError()), true);
    assert.equal(isPermanentDbError({ code: "22001" }), true);
    assert.equal(isPermanentDbError(transientError()), false);
    assert.equal(isPermanentDbError(new Error("connection terminated")), false);
});

test("a single bad row is isolated and the rest are written", async () => {
    const rows: Row[] = Array.from({ length: 62 }, (_, i) => ({
        id: i,
        bad: i === 41
    }));
    const { insert, written } = makeInsert();

    const result = await insertIsolatingBadRows(rows, insert);

    assert.deepEqual(
        result.rejected.map((r) => r.id),
        [41]
    );
    assert.deepEqual(result.retry, []);
    assert.equal(written.length, 61);
    assert.ok(!written.some((r) => r.bad));
});

test("a clean batch is written with one insert", async () => {
    const rows: Row[] = [{ id: 1 }, { id: 2 }];
    let calls = 0;
    const result = await insertIsolatingBadRows(rows, async () => {
        calls++;
    });
    assert.equal(calls, 1);
    assert.deepEqual(result.rejected, []);
    assert.deepEqual(result.retry, []);
});

test("a transient error returns rows for retry and never re-queues written rows", async () => {
    // row 3 is bad, forcing a split; row 70 hits a transient error
    const rows: Row[] = Array.from({ length: 100 }, (_, i) => ({
        id: i,
        bad: i === 3
    }));
    const { insert, written } = makeInsert({ transientOn: 70 });

    const result = await insertIsolatingBadRows(rows, insert);

    assert.deepEqual(
        result.rejected.map((r) => r.id),
        [3]
    );
    assert.ok(result.transientError);
    const writtenIds = new Set(written.map((r) => r.id));
    for (const r of result.retry) {
        assert.ok(!writtenIds.has(r.id), `row ${r.id} was written and queued`);
    }
    // every row is accounted for exactly once
    assert.equal(
        written.length + result.rejected.length + result.retry.length,
        100
    );
    assert.ok(result.retry.some((r) => r.id === 70));
});

test("a transient error on the whole batch hands everything back", async () => {
    const rows: Row[] = [{ id: 1 }, { id: 2 }];
    const result = await insertIsolatingBadRows(rows, async () => {
        throw transientError();
    });
    assert.deepEqual(result.retry, rows);
    assert.deepEqual(result.rejected, []);
});

test("capBuffer keeps the newest records", () => {
    const { buffer, dropped } = capBuffer([1, 2, 3, 4, 5], 3);
    assert.deepEqual(buffer, [3, 4, 5]);
    assert.equal(dropped, 2);
    assert.deepEqual(capBuffer([1, 2], 3), { buffer: [1, 2], dropped: 0 });
});
