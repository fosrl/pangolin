import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { parse as parseYaml } from "yaml";
import {
    db,
    resourcePolicies,
    resourcePolicyRules,
    resourceRules,
    resources,
    roles,
    type Transaction
} from "@server/db";
import { eq } from "drizzle-orm";
import { generatePublicResourceBlueprintYaml } from "@server/lib/blueprints/exportResourceBlueprint";
import { updatePublicResources } from "@server/lib/blueprints/publicResources";
import { ConfigSchema } from "@server/lib/blueprints/types";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";

let orgId: string;
let tcpResourceId: number;
let udpResourceId: number;
let httpResourceId: number;

async function createInlinePolicy(sso: boolean): Promise<number> {
    const [policy] = await db
        .insert(resourcePolicies)
        .values({
            orgId,
            niceId: testId("policy"),
            name: "Inline Policy",
            scope: "resource",
            sso
        })
        .returning({ resourcePolicyId: resourcePolicies.resourcePolicyId });
    return policy.resourcePolicyId;
}

before(async () => {
    orgId = await createTestOrg();

    const tcpPolicyId = await createInlinePolicy(false);
    const [tcpRes] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: testId("tcp"),
            name: "Postgres TCP",
            mode: "tcp",
            proxyPort: 5432,
            defaultResourcePolicyId: tcpPolicyId
        })
        .returning({ resourceId: resources.resourceId });
    tcpResourceId = tcpRes.resourceId;

    const udpPolicyId = await createInlinePolicy(false);
    const [udpRes] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: testId("udp"),
            name: "WireGuard UDP",
            mode: "udp",
            proxyPort: 51820,
            defaultResourcePolicyId: udpPolicyId
        })
        .returning({ resourceId: resources.resourceId });
    udpResourceId = udpRes.resourceId;

    const httpPolicyId = await createInlinePolicy(true);
    const [httpRes] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: testId("http"),
            name: "Web App",
            mode: "http",
            fullDomain: `${testId("app")}.example.com`,
            defaultResourcePolicyId: httpPolicyId
        })
        .returning({ resourceId: resources.resourceId });
    httpResourceId = httpRes.resourceId;
});

after(async () => {
    if (orgId) await deleteTestOrg(orgId);
});

test("exported TCP public resource blueprint omits auth and passes ConfigSchema validation", async () => {
    const { niceId, contents } =
        await generatePublicResourceBlueprintYaml(tcpResourceId);
    const parsed = parseYaml(contents);
    assert.equal(parsed["proxy-resources"][niceId].auth, undefined);

    const validated = ConfigSchema.safeParse(parsed);
    assert.equal(
        validated.success,
        true,
        validated.success ? undefined : validated.error.message
    );
});

test("exported UDP public resource blueprint omits auth and passes ConfigSchema validation", async () => {
    const { niceId, contents } =
        await generatePublicResourceBlueprintYaml(udpResourceId);
    const parsed = parseYaml(contents);
    assert.equal(parsed["proxy-resources"][niceId].auth, undefined);

    const validated = ConfigSchema.safeParse(parsed);
    assert.equal(
        validated.success,
        true,
        validated.success ? undefined : validated.error.message
    );
});

test("exported HTTP public resource blueprint still includes auth and passes ConfigSchema validation", async () => {
    const { niceId, contents } =
        await generatePublicResourceBlueprintYaml(httpResourceId);
    const parsed = parseYaml(contents);
    assert.equal(parsed["proxy-resources"][niceId].auth?.["sso-enabled"], true);

    const validated = ConfigSchema.safeParse(parsed);
    assert.equal(
        validated.success,
        true,
        validated.success ? undefined : validated.error.message
    );
});

test("exported TCP blueprint keeps the shared policy and resource rules", async () => {
    const [sharedPolicy] = await db
        .insert(resourcePolicies)
        .values({
            orgId,
            niceId: testId("shared"),
            name: "Shared Policy",
            scope: "global"
        })
        .returning();
    const [resource] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: testId("tcp-shared"),
            name: "Restricted TCP",
            mode: "tcp",
            proxyPort: 5433,
            resourcePolicyId: sharedPolicy.resourcePolicyId,
            defaultResourcePolicyId: await createInlinePolicy(false)
        })
        .returning();
    await db.insert(resourceRules).values({
        resourceId: resource.resourceId,
        priority: 1,
        action: "DROP",
        match: "CIDR",
        value: "203.0.113.0/24"
    });

    const { niceId, contents } = await generatePublicResourceBlueprintYaml(
        resource.resourceId
    );
    const parsed = parseYaml(contents);
    const exported = parsed["proxy-resources"][niceId];
    assert.equal(exported.auth, undefined);
    assert.equal(exported.policy, sharedPolicy.niceId);
    assert.equal(exported.rules.length, 1);
    assert.equal(ConfigSchema.safeParse(parsed).success, true);
});

test("a TCP resource keeps its inline rules through export and re-import", async () => {
    await db
        .insert(roles)
        .values({ orgId, name: "Admin", isAdmin: true, description: "Admin" });
    const policyId = await createInlinePolicy(false);
    await db.insert(resourcePolicyRules).values({
        resourcePolicyId: policyId,
        priority: 1,
        action: "DROP",
        match: "CIDR",
        value: "203.0.113.0/24"
    });
    const [source] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: testId("tcp-rules"),
            name: "TCP With Rules",
            mode: "tcp",
            proxyPort: 5434,
            defaultResourcePolicyId: policyId
        })
        .returning();

    const { niceId, contents } = await generatePublicResourceBlueprintYaml(
        source.resourceId
    );

    // Re-import into an org that no longer has the resource
    await db
        .delete(resources)
        .where(eq(resources.resourceId, source.resourceId));
    const config = ConfigSchema.parse(parseYaml(contents));
    await updatePublicResources(orgId, config, db as unknown as Transaction);

    const [imported] = await db
        .select()
        .from(resources)
        .where(eq(resources.niceId, niceId));
    assert.equal(imported.mode, "tcp");
    assert.equal(imported.proxyPort, 5434);

    const rules = await db
        .select({
            action: resourcePolicyRules.action,
            match: resourcePolicyRules.match,
            value: resourcePolicyRules.value
        })
        .from(resourcePolicyRules)
        .where(
            eq(
                resourcePolicyRules.resourcePolicyId,
                imported.defaultResourcePolicyId!
            )
        );
    assert.deepEqual(rules, [
        { action: "DROP", match: "CIDR", value: "203.0.113.0/24" }
    ]);
});
