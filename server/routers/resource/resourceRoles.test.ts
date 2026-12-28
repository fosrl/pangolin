import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import {
    apiKeyOrg,
    apiKeys,
    db,
    resourcePolicies,
    resources,
    rolePolicies,
    roles,
    siteResources,
    userOrgs,
    users
} from "@server/db";
import { eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { verifyApiKeyRoleAccess } from "@server/middlewares/integration/verifyApiKeyRoleAccess";
import { verifyRoleAccess } from "@server/middlewares/verifyRoleAccess";
import { queryResourcePolicy } from "@server/routers/policy/getResourcePolicy";
import { setSiteResourceRoles } from "@server/routers/siteResource/setSiteResourceRoles";
import { listResourceRoles } from "./listResourceRoles";
import { setResourceRoles } from "./setResourceRoles";

type Handler = (
    req: Request,
    res: Response,
    next: NextFunction
) => Promise<unknown>;

let ownOrg: string;
let otherOrg: string;
let ownRole: number;
let otherRole: number;
let resourceId: number;
let policyId: number;
let siteResourceId: number;
const userId = testId("user");
const apiKeyId = testId("key");

async function addRole(orgId: string): Promise<number> {
    const [role] = await db
        .insert(roles)
        .values({ orgId, name: testId("role") })
        .returning();
    return role.roleId;
}

// Returns the error a handler passed on, or the data it responded with
async function call(handler: Handler, req: object) {
    let error: any;
    let data: any;
    const res = {
        status: () => res,
        send: (sent: any) => (data = sent.data),
        json: (sent: any) => (data = sent.data)
    } as unknown as Response;
    await handler(
        { params: {}, body: {}, query: {}, ...req } as unknown as Request,
        res,
        ((passed: unknown) => (error = passed)) as NextFunction
    );
    return { error, data };
}

before(async () => {
    ownOrg = await createTestOrg();
    otherOrg = await createTestOrg();
    ownRole = await addRole(ownOrg);
    otherRole = await addRole(otherOrg);

    await db.insert(users).values({
        userId,
        username: userId,
        type: "internal",
        dateCreated: new Date().toISOString()
    });
    await db.insert(userOrgs).values({ userId, orgId: ownOrg });
    await db.insert(apiKeys).values({
        apiKeyId,
        name: "test",
        apiKeyHash: "test",
        lastChars: "test",
        createdAt: new Date().toISOString()
    });
    await db.insert(apiKeyOrg).values({ apiKeyId, orgId: ownOrg });

    const [policy] = await db
        .insert(resourcePolicies)
        .values({ orgId: ownOrg, niceId: testId("policy"), name: "test" })
        .returning();
    policyId = policy.resourcePolicyId;
    const [resource] = await db
        .insert(resources)
        .values({
            orgId: ownOrg,
            niceId: testId("resource"),
            name: "test",
            defaultResourcePolicyId: policyId
        })
        .returning();
    resourceId = resource.resourceId;
    const [siteResource] = await db
        .insert(siteResources)
        .values({
            orgId: ownOrg,
            niceId: testId("resource"),
            name: "test",
            mode: "host",
            destination: "10.0.0.1"
        })
        .returning();
    siteResourceId = siteResource.siteResourceId;
});

after(async () => {
    await deleteTestOrg(ownOrg);
    await deleteTestOrg(otherOrg);
    await db.delete(users).where(eq(users.userId, userId));
    await db.delete(apiKeys).where(eq(apiKeys.apiKeyId, apiKeyId));
});

test("role checks cover body.roleIds when the query names a role too", async () => {
    const request = (roleId: number) => ({
        query: { roleId: String(ownRole) },
        body: { roleIds: [roleId] },
        apiKey: { apiKeyId, isRoot: false },
        apiKeyOrg: { apiKeyId, orgId: ownOrg },
        user: { userId },
        userOrg: { userId, orgId: ownOrg },
        orgPolicyAllowed: true
    });
    for (const check of [verifyApiKeyRoleAccess, verifyRoleAccess]) {
        const own = await call(check, request(ownRole));
        assert.equal(own.error, undefined, check.name);
        const other = await call(check, request(otherRole));
        assert.equal(other.error?.status, 403, check.name);
    }
});

test("resources can't be given another org's roles", async () => {
    const body = { roleIds: [ownRole, otherRole] };
    const onPublic = await call(setResourceRoles, {
        params: { resourceId: String(resourceId) },
        body
    });
    assert.equal(onPublic.error?.status, 400);
    const onPrivate = await call(setSiteResourceRoles, {
        params: { siteResourceId: String(siteResourceId) },
        body
    });
    assert.equal(onPrivate.error?.status, 400);
    assert.equal(
        await db.$count(
            rolePolicies,
            eq(rolePolicies.resourcePolicyId, policyId)
        ),
        0
    );
});

test("another org's role already stored on a resource is not shown", async () => {
    await db.insert(rolePolicies).values([
        { roleId: ownRole, resourcePolicyId: policyId },
        { roleId: otherRole, resourcePolicyId: policyId }
    ]);
    const listed = await call(listResourceRoles, {
        params: { resourceId: String(resourceId) }
    });
    assert.deepEqual(
        listed.data.roles.map((r: any) => r.roleId),
        [ownRole]
    );
    const policy = await queryResourcePolicy({ resourcePolicyId: policyId });
    assert.deepEqual(
        policy?.roles.map((r) => r.roleId),
        [ownRole]
    );
});
