import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { db, domains, orgDomains, resources, roles } from "@server/db";
import { and, eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { ConfigSchema } from "./types";
import { updatePublicResources } from "./publicResources";
import { buildPublicResourceBlueprintConfig } from "./exportResourceBlueprint";

const domainId = testId("domain");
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
});

after(async () => {
    await deleteTestOrg(orgId);
    await db.delete(domains).where(eq(domains.domainId, domainId));
});

async function apply(niceId: string, resource: Record<string, unknown>) {
    const config = ConfigSchema.parse({
        "public-resources": { [niceId]: resource }
    });
    await db.transaction((trx) => updatePublicResources(orgId, config, trx));
    const [row] = await db
        .select()
        .from(resources)
        .where(and(eq(resources.niceId, niceId), eq(resources.orgId, orgId)));
    return row;
}

for (const forward of [true, false]) {
    test(`forward-identity-headers: ${forward} survives export and apply`, async () => {
        const niceId = testId("resource");
        const created = await apply(niceId, {
            name: niceId,
            mode: "http",
            "full-domain": `${niceId}.${domainId}.example.com`,
            "forward-identity-headers": forward
        });
        assert.equal(created.forwardIdentityHeaders, forward);

        const { config } = await buildPublicResourceBlueprintConfig(
            created.resourceId
        );
        const applied = await apply(niceId, config);
        assert.equal(applied.forwardIdentityHeaders, forward);
    });
}
