import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import {
    db,
    resourcePolicies,
    resourcePolicyRules,
    resourceRules,
    resources
} from "@server/db";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { listResourceRules } from "./listResourceRules";

let orgId: string;
let resourceId: number;
let policyResourceId: number;

// inserted out of order, so insert order and priority order differ.
const priorities = [30, 10, 20];

const rule = (priority: number) => ({
    action: "ACCEPT" as const,
    match: "PATH" as const,
    value: `/p${priority}`,
    priority
});

async function addResource(defaultResourcePolicyId: number | null) {
    const [row] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: testId("res"),
            name: "rules",
            defaultResourcePolicyId
        })
        .returning({ resourceId: resources.resourceId });
    return row.resourceId;
}

before(async () => {
    orgId = await createTestOrg();

    resourceId = await addResource(null);
    for (const priority of priorities) {
        await db
            .insert(resourceRules)
            .values({ resourceId, ...rule(priority) });
    }

    const [{ resourcePolicyId }] = await db
        .insert(resourcePolicies)
        .values({ orgId, niceId: testId("policy"), name: "rules" })
        .returning({ resourcePolicyId: resourcePolicies.resourcePolicyId });
    for (const priority of priorities) {
        await db
            .insert(resourcePolicyRules)
            .values({ resourcePolicyId, ...rule(priority) });
    }
    policyResourceId = await addResource(resourcePolicyId);
});

after(async () => {
    if (orgId) await deleteTestOrg(orgId);
});

async function listPriorities(id: number, limit: number, offset: number) {
    let body: any;
    const res = {
        status: () => res,
        send: (sent: unknown) => {
            body = sent;
            return res;
        }
    } as unknown as Response;
    let error: unknown;
    await listResourceRules(
        {
            params: { resourceId: String(id) },
            query: { limit: String(limit), offset: String(offset) }
        } as unknown as Request,
        res,
        ((err: unknown) => {
            error = err;
        }) as NextFunction
    );
    assert.equal(error, undefined);
    return body.data.rules.map((r: { priority: number }) => r.priority);
}

test("resource rules are paged in priority order", async () => {
    assert.deepEqual(await listPriorities(resourceId, 1000, 0), [10, 20, 30]);
    assert.deepEqual(await listPriorities(resourceId, 1, 0), [10]);
    assert.deepEqual(await listPriorities(resourceId, 2, 1), [20, 30]);
});

test("inline policy rules are paged in priority order", async () => {
    assert.deepEqual(await listPriorities(policyResourceId, 1, 0), [10]);
    assert.deepEqual(await listPriorities(policyResourceId, 2, 1), [20, 30]);
});
