import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import {
    db,
    resourcePolicies,
    resourcePolicyWhiteList,
    resources,
    resourceWhitelist
} from "@server/db";
import { eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { setResourceWhitelist } from "./setResourceWhitelist";

let orgId: string;
let policyId: number;
let withPolicy: number;
let withoutPolicy: number;

async function addResource(defaultResourcePolicyId: number | null) {
    const [resource] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: testId("resource"),
            name: "test",
            emailWhitelistEnabled: false,
            defaultResourcePolicyId
        })
        .returning();
    return resource.resourceId;
}

// Returns the status of the error the handler passed on, if any
async function setEmails(resourceId: number, emails: string[]) {
    let error: any;
    const res = {
        status: () => res,
        send: () => res,
        json: () => res
    } as unknown as Response;
    await setResourceWhitelist(
        {
            params: { resourceId: String(resourceId) },
            body: { emails }
        } as unknown as Request,
        res,
        ((passed: unknown) => (error = passed)) as NextFunction
    );
    return error?.status;
}

const countEmails = async () => [
    await db.$count(
        resourcePolicyWhiteList,
        eq(resourcePolicyWhiteList.resourcePolicyId, policyId)
    ),
    await db.$count(
        resourceWhitelist,
        eq(resourceWhitelist.resourceId, withoutPolicy)
    )
];

before(async () => {
    orgId = await createTestOrg();
    const [policy] = await db
        .insert(resourcePolicies)
        .values({
            orgId,
            niceId: testId("policy"),
            name: "test",
            emailWhitelistEnabled: false
        })
        .returning();
    policyId = policy.resourcePolicyId;
    withPolicy = await addResource(policyId);
    withoutPolicy = await addResource(null);
});

after(async () => {
    await deleteTestOrg(orgId);
});

test("a whitelist that is turned off can be emptied", async () => {
    await db
        .insert(resourcePolicyWhiteList)
        .values({ email: "a@example.com", resourcePolicyId: policyId });
    await db
        .insert(resourceWhitelist)
        .values({ email: "a@example.com", resourceId: withoutPolicy });
    assert.deepEqual(await countEmails(), [1, 1]);

    assert.equal(await setEmails(withPolicy, []), undefined);
    assert.equal(await setEmails(withoutPolicy, []), undefined);
    assert.deepEqual(await countEmails(), [0, 0]);
});

test("a whitelist that is turned off can't be given emails", async () => {
    assert.equal(await setEmails(withPolicy, ["a@example.com"]), 400);
    assert.equal(await setEmails(withoutPolicy, ["a@example.com"]), 400);
});
