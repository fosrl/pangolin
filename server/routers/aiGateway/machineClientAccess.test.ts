import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
    clientOrgRoles,
    clients,
    clientSiteResources,
    clientSiteResourcesAssociationsCache,
    db,
    roles,
    roleSiteResources,
    siteResources,
    users
} from "@server/db";
import { eq, inArray } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { isMachineClientGrantedSiteResource } from "./machineClientAccess";

let orgId: string;
let otherOrgId: string;
let userId: string;
let siteResourceId: number;
let otherSiteResourceId: number;
let grantedRole: number;
let otherRole: number;
let roleMachine: number;
let directMachine: number;
let ungrantedMachine: number;
let cacheOnlyMachine: number;
let wrongRoleMachine: number;
let otherOrgMachine: number;
let userOwned: number;

async function insertClient(
    org: string,
    subnet: string,
    owner: string | null
): Promise<number> {
    const [row] = await db
        .insert(clients)
        .values({
            orgId: org,
            niceId: testId("client"),
            name: testId("client"),
            subnet,
            type: "olm",
            userId: owner
        })
        .returning({ clientId: clients.clientId });
    return row.clientId;
}

async function insertSiteResource(org: string): Promise<number> {
    const [row] = await db
        .insert(siteResources)
        .values({
            orgId: org,
            niceId: testId("sr"),
            name: testId("sr"),
            mode: "inference"
        })
        .returning({ siteResourceId: siteResources.siteResourceId });
    return row.siteResourceId;
}

async function insertRole(org: string): Promise<number> {
    const [row] = await db
        .insert(roles)
        .values({ orgId: org, name: testId("role") })
        .returning({ roleId: roles.roleId });
    return row.roleId;
}

const check = (clientId: number, resourceId = siteResourceId) =>
    isMachineClientGrantedSiteResource({
        clientId,
        orgId,
        siteResourceId: resourceId
    });

before(async () => {
    orgId = await createTestOrg();
    otherOrgId = await createTestOrg();
    userId = testId("user");
    await db.insert(users).values({
        userId,
        email: `${userId}@example.com`,
        username: userId,
        type: "internal",
        dateCreated: new Date().toISOString(),
        emailVerified: true,
        twoFactorEnabled: false
    });

    siteResourceId = await insertSiteResource(orgId);
    otherSiteResourceId = await insertSiteResource(orgId);
    grantedRole = await insertRole(orgId);
    otherRole = await insertRole(orgId);
    await db
        .insert(roleSiteResources)
        .values({ roleId: grantedRole, siteResourceId });

    roleMachine = await insertClient(orgId, "100.9.250.1/20", null);
    directMachine = await insertClient(orgId, "100.9.250.2/20", null);
    ungrantedMachine = await insertClient(orgId, "100.9.250.3/20", null);
    cacheOnlyMachine = await insertClient(orgId, "100.9.250.4/20", null);
    wrongRoleMachine = await insertClient(orgId, "100.9.250.5/20", null);
    otherOrgMachine = await insertClient(otherOrgId, "100.9.250.6/20", null);
    userOwned = await insertClient(orgId, "100.9.250.7/20", userId);

    await db
        .insert(clientOrgRoles)
        .values({ clientId: roleMachine, orgId, roleId: grantedRole });
    await db
        .insert(clientOrgRoles)
        .values({ clientId: wrongRoleMachine, orgId, roleId: otherRole });
    // A client row in another org that carries the granted role id.
    await db.insert(clientOrgRoles).values({
        clientId: otherOrgMachine,
        orgId: otherOrgId,
        roleId: grantedRole
    });
    await db
        .insert(clientSiteResources)
        .values({ clientId: directMachine, siteResourceId });
    await db
        .insert(clientSiteResources)
        .values({ clientId: userOwned, siteResourceId });
    await db
        .insert(clientOrgRoles)
        .values({ clientId: userOwned, orgId, roleId: grantedRole });
    // Only the derived cache says this client has access; the grants do not.
    await db
        .insert(clientSiteResourcesAssociationsCache)
        .values({ clientId: cacheOnlyMachine, siteResourceId });
});

after(async () => {
    const ids = [
        roleMachine,
        directMachine,
        ungrantedMachine,
        cacheOnlyMachine,
        wrongRoleMachine,
        otherOrgMachine,
        userOwned
    ].filter((id) => id !== undefined);
    if (ids.length > 0) {
        await db
            .delete(clientSiteResourcesAssociationsCache)
            .where(inArray(clientSiteResourcesAssociationsCache.clientId, ids));
    }
    if (orgId) await deleteTestOrg(orgId);
    if (otherOrgId) await deleteTestOrg(otherOrgId);
    if (userId) await db.delete(users).where(eq(users.userId, userId));
});

test("a machine client whose role is granted the site resource is allowed", async () => {
    assert.equal(await check(roleMachine), true);
});

test("a machine client granted the site resource directly is allowed", async () => {
    assert.equal(await check(directMachine), true);
});

test("a machine client with no grant is refused", async () => {
    assert.equal(await check(ungrantedMachine), false);
});

test("a machine client whose role is not granted the site resource is refused", async () => {
    assert.equal(await check(wrongRoleMachine), false);
});

test("a role grant on one site resource does not open another", async () => {
    assert.equal(await check(roleMachine, otherSiteResourceId), false);
});

test("the derived association cache alone is not a grant", async () => {
    assert.equal(await check(cacheOnlyMachine), false);
});

test("a machine client of another org is refused", async () => {
    assert.equal(await check(otherOrgMachine), false);
});

test("a user-owned client is not treated as a machine client", async () => {
    assert.equal(await check(userOwned), false);
});

test("an unknown client is refused", async () => {
    assert.equal(await check(-1), false);
});
