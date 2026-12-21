import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { parse as parseYaml } from "yaml";
import { db, resourcePolicies, resources } from "@server/db";
import { generatePublicResourceBlueprintYaml } from "@server/lib/blueprints/exportResourceBlueprint";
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
