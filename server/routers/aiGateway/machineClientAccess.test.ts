import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
    clients,
    clientSiteResourcesAssociationsCache,
    db,
    users
} from "@server/db";
import { eq, inArray } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { isMachineClientGrantedSiteResource } from "./machineClientAccess";

const SITE_RESOURCE_ID = 987654321;
const OTHER_SITE_RESOURCE_ID = 987654322;

let orgId: string;
let otherOrgId: string;
let userId: string;
let grantedMachine: number;
let ungrantedMachine: number;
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

    grantedMachine = await insertClient(orgId, "100.9.250.1/20", null);
    ungrantedMachine = await insertClient(orgId, "100.9.250.2/20", null);
    otherOrgMachine = await insertClient(otherOrgId, "100.9.250.3/20", null);
    userOwned = await insertClient(orgId, "100.9.250.4/20", userId);

    // The association cache is what rebuildClientAssociations fills from a
    // machine client's roles and direct grants.
    await db.insert(clientSiteResourcesAssociationsCache).values(
        [grantedMachine, otherOrgMachine, userOwned].map((clientId) => ({
            clientId,
            siteResourceId: SITE_RESOURCE_ID
        }))
    );
});

after(async () => {
    const ids = [grantedMachine, ungrantedMachine, otherOrgMachine, userOwned];
    await db.delete(clientSiteResourcesAssociationsCache).where(
        inArray(
            clientSiteResourcesAssociationsCache.clientId,
            ids.filter((id) => id !== undefined)
        )
    );
    if (orgId) await deleteTestOrg(orgId);
    if (otherOrgId) await deleteTestOrg(otherOrgId);
    if (userId) await db.delete(users).where(eq(users.userId, userId));
});

test("a machine client granted the site resource is allowed", async () => {
    assert.equal(
        await isMachineClientGrantedSiteResource({
            clientId: grantedMachine,
            orgId,
            siteResourceId: SITE_RESOURCE_ID
        }),
        true
    );
});

test("a machine client with no grant is refused", async () => {
    assert.equal(
        await isMachineClientGrantedSiteResource({
            clientId: ungrantedMachine,
            orgId,
            siteResourceId: SITE_RESOURCE_ID
        }),
        false
    );
});

test("a grant on one site resource does not open another", async () => {
    assert.equal(
        await isMachineClientGrantedSiteResource({
            clientId: grantedMachine,
            orgId,
            siteResourceId: OTHER_SITE_RESOURCE_ID
        }),
        false
    );
});

test("a machine client of another org is refused even with a cached grant", async () => {
    assert.equal(
        await isMachineClientGrantedSiteResource({
            clientId: otherOrgMachine,
            orgId,
            siteResourceId: SITE_RESOURCE_ID
        }),
        false
    );
});

test("a user-owned client is not treated as a machine client", async () => {
    assert.equal(
        await isMachineClientGrantedSiteResource({
            clientId: userOwned,
            orgId,
            siteResourceId: SITE_RESOURCE_ID
        }),
        false
    );
});

test("an unknown client is refused", async () => {
    assert.equal(
        await isMachineClientGrantedSiteResource({
            clientId: -1,
            orgId,
            siteResourceId: SITE_RESOURCE_ID
        }),
        false
    );
});
