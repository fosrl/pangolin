import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
    db,
    domains,
    orgDomains,
    resources,
    roles,
    sites,
    userOrgs,
    userPolicies,
    users
} from "@server/db";
import { and, eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { ConfigSchema } from "./types";
import { updatePublicResources } from "./publicResources";

const domainId = testId("domain");
const siteNiceId = testId("site");
const userId = testId("user");
const username = testId("username");
const email = `${userId}@example.com`;

let orgId: string;

before(async () => {
    orgId = await createTestOrg();
    await db.insert(domains).values({
        domainId,
        baseDomain: `${domainId}.example.com`,
        type: "wildcard",
        verified: true
    });
    await db.insert(orgDomains).values({ orgId, domainId });
    await db.insert(roles).values({ orgId, name: "Admin", isAdmin: true });
    await db
        .insert(sites)
        .values({ orgId, niceId: siteNiceId, name: "site", type: "newt" });
    await db.insert(users).values({
        userId,
        username,
        email,
        type: "oidc",
        dateCreated: new Date().toISOString()
    });
    await db.insert(userOrgs).values({ userId, orgId });
});

after(async () => {
    await deleteTestOrg(orgId);
    await db.delete(users).where(eq(users.userId, userId));
    await db.delete(domains).where(eq(domains.domainId, domainId));
});

/** Applies the resource and returns the ids of the users it gives access to. */
async function apply(niceId: string, ssoUsers: string[]) {
    const config = ConfigSchema.parse({
        "public-resources": {
            [niceId]: {
                name: niceId,
                mode: "http",
                "full-domain": `${niceId}.${domainId}.example.com`,
                auth: { "sso-enabled": true, "sso-users": ssoUsers },
                targets: [
                    {
                        site: siteNiceId,
                        hostname: "app",
                        method: "http",
                        port: 80
                    }
                ]
            }
        }
    });
    await db.transaction((trx) => updatePublicResources(orgId, config, trx));

    const rows = await db
        .select({ userId: userPolicies.userId })
        .from(resources)
        .innerJoin(
            userPolicies,
            eq(userPolicies.resourcePolicyId, resources.defaultResourcePolicyId)
        )
        .where(and(eq(resources.niceId, niceId), eq(resources.orgId, orgId)));
    return rows.map((row) => row.userId);
}

for (const [label, identifier] of [
    ["email", email],
    ["username", username]
]) {
    test(`a user listed by ${label} keeps access when the blueprint is applied again`, async () => {
        const niceId = testId("resource");
        assert.deepEqual(await apply(niceId, [identifier]), [userId]);
        assert.deepEqual(await apply(niceId, [identifier]), [userId]);
        assert.deepEqual(
            await apply(niceId, []),
            [],
            "taking the user off the list still removes access"
        );
    });
}
