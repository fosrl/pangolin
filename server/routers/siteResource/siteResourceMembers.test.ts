import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import {
    clients,
    clientSiteResources,
    db,
    orgs,
    roles,
    roleSiteResources,
    siteResources,
    userOrgs,
    users,
    userSiteResources
} from "@server/db";
import { eq } from "drizzle-orm";
import {
    createTestAdminRole,
    createTestOrg,
    deleteTestOrg,
    testId
} from "@test/db";
import { areAllInOrg } from "@server/lib/orgMembers";
import { listSiteResourceClients } from "./listSiteResourceClients";
import { listSiteResourceRoles } from "./listSiteResourceRoles";
import { listSiteResourceUsers } from "./listSiteResourceUsers";
import { createSiteResource } from "./createSiteResource";
import { updateSiteResource } from "./updateSiteResource";

type Members = { roleId: number; userId: string; clientId: number };
type Handler = (
    req: Request,
    res: Response,
    next: NextFunction
) => Promise<unknown>;

let ownOrg: string;
let otherOrg: string;
let own: Members;
let other: Members;
let siteResourceId: number;

async function addMembers(orgId: string): Promise<Members> {
    const userId = testId("user");
    await db.insert(users).values({
        userId,
        username: userId,
        email: `${userId}@example.com`,
        type: "internal",
        dateCreated: new Date().toISOString()
    });
    await db.insert(userOrgs).values({ userId, orgId });
    const [role] = await db
        .insert(roles)
        .values({ orgId, name: testId("role") })
        .returning();
    const [client] = await db
        .insert(clients)
        .values({
            orgId,
            niceId: testId("client"),
            name: testId("client"),
            subnet: "100.90.128.5/32",
            type: "olm"
        })
        .returning();
    return { roleId: role.roleId, userId, clientId: client.clientId };
}

// Returns the error a handler passed on, or the data it responded with
async function call(handler: Handler, params: object, body: object = {}) {
    let error: any;
    let data: any;
    const res = {
        status: () => res,
        send: (sent: any) => (data = sent.data),
        json: (sent: any) => (data = sent.data)
    } as unknown as Response;
    await handler(
        { params, body, query: {}, headers: {} } as unknown as Request,
        res,
        ((passed: unknown) => (error = passed)) as NextFunction
    );
    return { error, data };
}

before(async () => {
    ownOrg = await createTestOrg();
    otherOrg = await createTestOrg();
    await db
        .update(orgs)
        .set({ subnet: "100.90.128.0/24", utilitySubnet: "100.96.128.0/24" })
        .where(eq(orgs.orgId, ownOrg));
    await createTestAdminRole(ownOrg);
    own = await addMembers(ownOrg);
    other = await addMembers(otherOrg);

    const niceId = testId("resource");
    const [resource] = await db
        .insert(siteResources)
        .values({
            orgId: ownOrg,
            niceId,
            name: niceId,
            mode: "host",
            destination: "10.0.0.1"
        })
        .returning();
    siteResourceId = resource.siteResourceId;
});

after(async () => {
    await deleteTestOrg(ownOrg);
    await deleteTestOrg(otherOrg);
    for (const { userId } of [own, other]) {
        await db.delete(users).where(eq(users.userId, userId));
    }
});

test("areAllInOrg accepts only the org's own roles, users and clients", async () => {
    assert.equal(await areAllInOrg(ownOrg, {}), true);
    assert.equal(
        await areAllInOrg(ownOrg, {
            roleIds: [own.roleId, own.roleId],
            userIds: [own.userId],
            clientIds: [own.clientId]
        }),
        true
    );
    for (const ids of [
        { roleIds: [own.roleId, other.roleId] },
        { userIds: [own.userId, other.userId] },
        { clientIds: [own.clientId, other.clientId] }
    ]) {
        assert.equal(await areAllInOrg(ownOrg, ids), false);
    }
});

test("private resources can't be given another org's members", async () => {
    for (const ids of [
        { roleIds: [other.roleId] },
        { userIds: [other.userId] },
        { clientIds: [other.clientId] }
    ]) {
        const updated = await call(
            updateSiteResource,
            { siteResourceId: String(siteResourceId) },
            ids
        );
        assert.equal(updated.error?.status, 400);
        assert.match(updated.error.message, /belong to this organization/);

        const created = await call(
            createSiteResource,
            { orgId: ownOrg },
            {
                name: testId("resource"),
                mode: "host",
                destination: "10.0.0.2",
                alias: "test.internal",
                siteIds: [999999999], // the members are checked before the site
                roleIds: [],
                userIds: [],
                clientIds: [],
                ...ids
            }
        );
        assert.equal(created.error?.status, 400);
        assert.match(created.error.message, /belong to this organization/);
    }
});

test("members of another org already stored on a resource are not listed", async () => {
    for (const { roleId, userId, clientId } of [own, other]) {
        await db.insert(roleSiteResources).values({ roleId, siteResourceId });
        await db.insert(userSiteResources).values({ userId, siteResourceId });
        await db
            .insert(clientSiteResources)
            .values({ clientId, siteResourceId });
    }
    const params = { siteResourceId: String(siteResourceId) };

    const listedRoles = await call(listSiteResourceRoles, params);
    assert.deepEqual(
        listedRoles.data.roles.map((r: any) => r.roleId),
        [own.roleId]
    );
    const listedUsers = await call(listSiteResourceUsers, params);
    assert.deepEqual(
        listedUsers.data.users.map((u: any) => u.userId),
        [own.userId]
    );
    const listedClients = await call(listSiteResourceClients, params);
    assert.deepEqual(
        listedClients.data.clients.map((c: any) => c.clientId),
        [own.clientId]
    );
});
