import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { db, sites, targetHealthCheck, targets } from "@server/db";
import { eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { handleHealthcheckStatusMessage } from "./handleHealthcheckStatusMessage";

let orgId: string;
let siteId: number;
let healthCheckId: number;

before(async () => {
    orgId = await createTestOrg();
    const [site] = await db
        .insert(sites)
        .values({
            orgId,
            niceId: testId("site"),
            name: "test site",
            type: "newt"
        })
        .returning();
    siteId = site.siteId;

    const [target] = await db
        .insert(targets)
        .values({ siteId, ip: "10.0.0.9", port: 8080 })
        .returning();

    const [healthCheck] = await db
        .insert(targetHealthCheck)
        .values({
            targetId: target.targetId,
            orgId,
            siteId,
            hcEnabled: true,
            hcHealth: "unknown"
        })
        .returning();
    healthCheckId = healthCheck.targetHealthCheckId;
});

after(async () => {
    if (orgId) {
        await deleteTestOrg(orgId);
    }
});

async function report(
    status: string,
    lastError: string | undefined,
    lastCheck: string
) {
    await handleHealthcheckStatusMessage({
        message: {
            type: "newt/healthcheck/status",
            data: {
                targets: {
                    [healthCheckId]: {
                        status,
                        lastError,
                        lastCheck,
                        checkCount: 1,
                        config: {
                            id: String(healthCheckId),
                            hcEnabled: true
                        }
                    }
                }
            }
        },
        client: { siteId },
        clientType: "newt",
        sendToClient: async () => true,
        broadcastToAllExcept: async () => {}
    } as any);
}

async function currentRow() {
    const [row] = await db
        .select()
        .from(targetHealthCheck)
        .where(eq(targetHealthCheck.targetHealthCheckId, healthCheckId));
    return row;
}

test("persists the failure reason and last check time from newt", async () => {
    await report(
        "unhealthy",
        "dial tcp 10.0.0.9:8080: connect: connection refused",
        "2026-01-02T03:04:05Z"
    );

    const row = await currentRow();
    assert.equal(row.hcHealth, "unhealthy");
    assert.equal(
        row.hcLastError,
        "dial tcp 10.0.0.9:8080: connect: connection refused"
    );
    assert.equal(
        row.hcLastCheckedAt,
        Math.floor(Date.parse("2026-01-02T03:04:05Z") / 1000)
    );
});

test("updates the failure reason when the status stays unhealthy", async () => {
    await report(
        "unhealthy",
        "request timed out after 3s",
        "2026-01-02T03:05:05Z"
    );

    const row = await currentRow();
    assert.equal(row.hcHealth, "unhealthy");
    assert.equal(row.hcLastError, "request timed out after 3s");
});

test("stores long failure reasons truncated", async () => {
    await report("unhealthy", "x".repeat(1500), "2026-01-02T03:06:05Z");

    const row = await currentRow();
    assert.equal(row.hcLastError?.length, 1000);
});

test("clears the failure reason when the check becomes healthy", async () => {
    await report("healthy", undefined, "2026-01-02T03:07:05Z");

    const row = await currentRow();
    assert.equal(row.hcHealth, "healthy");
    assert.equal(row.hcLastError, null);
});
