import { after, test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import {
    db,
    domainNamespaces,
    domains,
    orgs,
    sites,
    siteResources
} from "@server/db";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { createSiteResource } from "./createSiteResource";
import { updateSiteResource } from "./updateSiteResource";

const orgId = await createTestOrg();
const domainId = testId("domain");
const namespaceId = testId("namespace");

await db.insert(domains).values({
    domainId,
    baseDomain: `${testId("shared")}.example.com`.toLowerCase(),
    type: "ns",
    verified: true
});
await db
    .insert(domainNamespaces)
    .values({ domainNamespaceId: namespaceId, domainId });
await db
    .update(orgs)
    .set({ subnet: "100.90.0.0/24", utilitySubnet: "100.96.0.0/24" })
    .where(eq(orgs.orgId, orgId));
const [site] = await db
    .insert(sites)
    .values({ orgId, niceId: testId("site"), name: "site", type: "newt" })
    .returning();

after(async () => {
    await db
        .delete(domainNamespaces)
        .where(eq(domainNamespaces.domainNamespaceId, namespaceId));
    await db.delete(domains).where(eq(domains.domainId, domainId));
    await deleteTestOrg(orgId);
});

test("a private resource can't be created on a provided domain", async () => {
    let error: any;
    await createSiteResource(
        {
            params: { orgId },
            body: {
                name: "private",
                mode: "http",
                scheme: "http",
                ssl: true,
                destination: "localhost",
                destinationPort: 80,
                siteIds: [site.siteId],
                domainId,
                subdomain: "victim",
                userIds: [],
                roleIds: [],
                clientIds: []
            }
        } as any,
        {} as any,
        (e?: unknown) => {
            error = e;
        }
    );

    assert.equal(error?.status, 400);
    assert.match(error.message, /Provided domains/);
    const rows = await db
        .select()
        .from(siteResources)
        .where(eq(siteResources.orgId, orgId));
    assert.equal(rows.length, 0);
});

test("a private resource can't be moved onto a provided domain", async () => {
    const [resource] = await db
        .insert(siteResources)
        .values({
            orgId,
            niceId: testId("siteresource"),
            name: "private",
            mode: "http",
            scheme: "http",
            destination: "localhost",
            destinationPort: 80
        })
        .returning();

    let error: any;
    await updateSiteResource(
        {
            params: { siteResourceId: String(resource.siteResourceId) },
            body: { domainId, subdomain: "victim", siteIds: [site.siteId] }
        } as any,
        {} as any,
        (e?: unknown) => {
            error = e;
        }
    );

    assert.equal(error?.status, 400);
    assert.match(error.message, /Provided domains/);
});
