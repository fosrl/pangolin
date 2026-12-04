import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import {
    db,
    domains,
    orgDomains,
    resourcePolicies,
    resourcePolicyWhiteList,
    rolePolicies,
    roles,
    userOrgs,
    userPolicies,
    users
} from "@server/db";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { updatePublicResources } from "./publicResources";
import { ConfigSchema } from "./types";

test("reapplying a public resource preserves omitted access lists and clears explicit empty lists", async (t) => {
    const orgId = await createTestOrg();
    const domainId = testId("domain");
    const host = `${domainId}.example.test`;
    const userId = testId("user");
    t.after(async () => {
        await deleteTestOrg(orgId);
        await db.delete(domains).where(eq(domains.domainId, domainId));
        await db.delete(users).where(eq(users.userId, userId));
    });

    await db
        .insert(domains)
        .values({ domainId, baseDomain: host, type: "cname", verified: true });
    await db.insert(orgDomains).values({ orgId, domainId });
    const [admin] = await db
        .insert(roles)
        .values({ orgId, name: "Admin", isAdmin: true })
        .returning();
    const [role] = await db
        .insert(roles)
        .values({ orgId, name: "Engineering" })
        .returning();
    await db.insert(users).values({
        userId,
        username: userId,
        type: "internal",
        dateCreated: new Date().toISOString()
    });
    await db.insert(userOrgs).values({ userId, orgId });

    async function apply(lists: Record<string, string[]>) {
        const config = ConfigSchema.parse({
            "public-resources": {
                app: {
                    name: "App",
                    mode: "http",
                    "full-domain": host,
                    auth: { "sso-enabled": true, ...lists }
                }
            }
        });
        return db.transaction((trx) =>
            updatePublicResources(orgId, config, trx)
        );
    }

    const lists = {
        "sso-roles": [role.name],
        "sso-users": [userId],
        "whitelist-users": ["member@example.test"]
    };
    const [created] = await apply(lists);
    const id = created.proxyResource.defaultResourcePolicyId;
    assert.ok(id);
    const readAccess = async () => {
        const [policy] = await db
            .select()
            .from(resourcePolicies)
            .where(eq(resourcePolicies.resourcePolicyId, id));
        const emails = await db
            .select()
            .from(resourcePolicyWhiteList)
            .where(eq(resourcePolicyWhiteList.resourcePolicyId, id));
        const roleRows = await db
            .select()
            .from(rolePolicies)
            .where(eq(rolePolicies.resourcePolicyId, id))
            .orderBy(rolePolicies.roleId);
        const userRows = await db
            .select()
            .from(userPolicies)
            .where(eq(userPolicies.resourcePolicyId, id));
        return {
            enabled: policy.emailWhitelistEnabled,
            emails: emails.map((r) => r.email),
            roles: roleRows.map((r) => r.roleId),
            users: userRows.map((r) => r.userId)
        };
    };
    const expected = {
        enabled: true,
        emails: lists["whitelist-users"],
        roles: [admin.roleId, role.roleId],
        users: [userId]
    };
    assert.deepEqual(await readAccess(), expected);
    await apply({});
    assert.deepEqual(await readAccess(), expected);
    await apply({ "whitelist-users": [] });
    assert.deepEqual(await readAccess(), {
        ...expected,
        enabled: false,
        emails: []
    });
    await apply({ "sso-roles": [], "sso-users": [] });
    assert.deepEqual(await readAccess(), {
        enabled: false,
        emails: [],
        roles: [admin.roleId],
        users: []
    });
});
