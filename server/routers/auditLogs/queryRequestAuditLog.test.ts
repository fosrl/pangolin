import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { logsDb, requestAuditLog } from "@server/db";
import { eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg } from "@test/db";
import {
    countRequestQuery,
    queryAccessAuditLogsQuery,
    queryRequestAuditLogs
} from "./queryRequestAuditLog";

let orgId: string;
let otherOrgId: string;
const now = Math.floor(Date.now() / 1000);

before(async () => {
    orgId = await createTestOrg();
    otherOrgId = await createTestOrg();
    // Rows that must never come back: another org's, and one older than the window
    await logsDb.insert(requestAuditLog).values(
        [
            { orgId: otherOrgId, timestamp: now - 60 },
            { orgId, timestamp: now - 30 * 24 * 60 * 60 }
        ].map((row) => ({
            ...row,
            action: true,
            reason: 100,
            host: "hidden.example.com"
        }))
    );
    await logsDb.insert(requestAuditLog).values(
        ["a.example.com", "b.example.com", "b.example.com"].map((host) => ({
            timestamp: now - 60,
            orgId,
            action: true,
            reason: 100,
            host
        }))
    );
});

after(async () => {
    for (const id of [orgId, otherOrgId]) {
        if (!id) continue;
        await logsDb
            .delete(requestAuditLog)
            .where(eq(requestAuditLog.orgId, id));
        await deleteTestOrg(id);
    }
});

test("the request log count stops at the limit", async () => {
    const data = { ...queryAccessAuditLogsQuery.parse({}), orgId };

    const [capped] = await countRequestQuery(data, 2);
    const [all] = await countRequestQuery(data, 10);

    assert.equal(Number(capped.count), 2);
    assert.equal(Number(all.count), 3);
});

test("the request log returns its total and filter options", async () => {
    let body: any;
    const res = {
        status() {
            return this;
        },
        send(payload: unknown) {
            body = payload;
            return this;
        }
    };

    await queryRequestAuditLogs(
        { query: {}, params: { orgId } } as any,
        res as any,
        (err?: unknown) => assert.fail(String(err))
    );

    assert.equal(Number(body.data.pagination.total), 3);
    assert.equal(body.data.log.length, 3);
    assert.deepEqual(body.data.filterAttributes.hosts.sort(), [
        "a.example.com",
        "b.example.com"
    ]);
});
