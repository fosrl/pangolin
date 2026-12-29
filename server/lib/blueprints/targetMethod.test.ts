import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
    db,
    domains,
    orgDomains,
    resources,
    roles,
    sites,
    targets
} from "@server/db";
import { eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { alertTransaction } from "@server/lib/alerts";
import { processContainerLabels } from "./parseDockerContainers";
import { ConfigSchema } from "./types";
import { updatePublicResources } from "./publicResources";

let orgId: string;
let domainId: string;
let baseDomain: string;
let siteId: number;

before(async () => {
    orgId = await createTestOrg();
    domainId = testId("domain");
    baseDomain = `${domainId}.example.com`;
    await db.insert(domains).values({
        domainId,
        baseDomain,
        type: "wildcard",
        verified: true
    });
    await db.insert(orgDomains).values({ orgId, domainId });
    await db.insert(roles).values({ orgId, name: "Admin", isAdmin: true });
    const [site] = await db
        .insert(sites)
        .values({
            orgId,
            niceId: testId("site"),
            name: "site",
            type: "newt"
        })
        .returning();
    siteId = site.siteId;
});

after(async () => {
    await deleteTestOrg(orgId);
    await db.delete(domains).where(eq(domains.domainId, domainId));
});

async function applyLabels(labels: Record<string, string>) {
    const blueprint = processContainerLabels([
        {
            id: "c1",
            name: "app",
            image: "app",
            state: "running",
            status: "Up",
            ports: [{ privatePort: 80, publicPort: 80, type: "tcp", ip: "" }],
            labels,
            created: 0,
            networks: {},
            hostname: "app"
        }
    ]);
    const config = ConfigSchema.parse(blueprint);
    await alertTransaction((tx) =>
        updatePublicResources(orgId, config, tx, siteId)
    );
}

async function resourceTargets(niceId: string) {
    return db
        .select({ method: targets.method, mode: targets.mode })
        .from(targets)
        .innerJoin(resources, eq(resources.resourceId, targets.resourceId))
        .where(eq(resources.niceId, niceId))
        .orderBy(targets.targetId);
}

function httpResourceLabels(niceId: string, method: string) {
    const p = `pangolin.public-resources.${niceId}`;
    return {
        [`${p}.name`]: niceId,
        [`${p}.mode`]: "http",
        [`${p}.full-domain`]: `${niceId}.${baseDomain}`,
        [`${p}.targets[0].method`]: method
    };
}

for (const method of ["http", "https", "h2c"]) {
    test(`Docker label target method=${method} is stored on create and update`, async () => {
        const niceId = testId("res");
        const labels = httpResourceLabels(niceId, method);

        await applyLabels(labels);
        assert.deepEqual(await resourceTargets(niceId), [
            { method, mode: "http" }
        ]);

        await applyLabels(labels);
        assert.deepEqual(await resourceTargets(niceId), [
            { method, mode: "http" }
        ]);
    });
}

// Issue #4289: labels that only set targets for a resource defined elsewhere
// have no mode, and the update wrote method = null.
for (const method of ["http", "https"]) {
    test(`targets-only Docker labels store method=${method} on an existing http resource`, async () => {
        const niceId = testId("res");
        await applyLabels(httpResourceLabels(niceId, "h2c"));

        await applyLabels({
            [`pangolin.public-resources.${niceId}.targets[0].method`]: method
        });
        assert.deepEqual(await resourceTargets(niceId), [
            { method, mode: "http" }
        ]);
    });
}

test("targets-only Docker labels add a target with the existing resource's mode", async () => {
    const niceId = testId("res");
    const p = `pangolin.public-resources.${niceId}`;
    await applyLabels({
        [`${p}.name`]: niceId,
        [`${p}.mode`]: "tcp",
        [`${p}.proxy-port`]: String(40000 + Math.floor(Math.random() * 20000)),
        [`${p}.targets[0].hostname`]: "app"
    });

    await applyLabels({
        [`${p}.targets[0].hostname`]: "app",
        [`${p}.targets[1].hostname`]: "app2"
    });
    assert.deepEqual(await resourceTargets(niceId), [
        { method: null, mode: "tcp" },
        { method: null, mode: "tcp" }
    ]);
});
