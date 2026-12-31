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
import { asc, eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { alertTransaction } from "@server/lib/alerts";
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

function blueprint(
    niceId: string,
    targetList: { name?: string; path: string }[]
) {
    return {
        "public-resources": {
            [niceId]: {
                name: niceId,
                mode: "http",
                "full-domain": `${niceId}.${baseDomain}`,
                targets: targetList.map((t) => ({
                    ...t,
                    method: "http",
                    hostname: "app",
                    port: 80
                }))
            }
        }
    };
}

async function apply(config: unknown) {
    const parsed = ConfigSchema.parse(config);
    await alertTransaction((tx) =>
        updatePublicResources(orgId, parsed, tx, siteId)
    );
}

async function rows(niceId: string) {
    return db
        .select({
            targetId: targets.targetId,
            name: targets.name,
            path: targets.path
        })
        .from(targets)
        .innerJoin(resources, eq(resources.resourceId, targets.resourceId))
        .where(eq(resources.niceId, niceId))
        .orderBy(asc(targets.targetId));
}

test("removing a named target leaves the other targets' rows untouched", async () => {
    const niceId = testId("res");
    await apply(
        blueprint(niceId, [
            { name: "api", path: "/api" },
            { name: "billing", path: "/billing" },
            { name: "admin", path: "/admin" }
        ])
    );
    const [api, , admin] = await rows(niceId);

    await apply(
        blueprint(niceId, [
            { name: "api", path: "/api" },
            { name: "admin", path: "/admin" }
        ])
    );
    assert.deepEqual(await rows(niceId), [api, admin]);
});

test("naming existing targets keeps their rows", async () => {
    const niceId = testId("res");
    await apply(blueprint(niceId, [{ path: "/api" }, { path: "/admin" }]));
    const [api, admin] = await rows(niceId);

    await apply(
        blueprint(niceId, [
            { name: "api", path: "/api" },
            { name: "admin", path: "/admin" }
        ])
    );
    assert.deepEqual(await rows(niceId), [
        { ...api, name: "api" },
        { ...admin, name: "admin" }
    ]);
});

test("duplicate target names in one resource are rejected", () => {
    const result = ConfigSchema.safeParse(
        blueprint(testId("res"), [
            { name: "api", path: "/a" },
            { name: "api", path: "/b" }
        ])
    );
    assert.equal(result.success, false);
});

test("two sites adding a target of the same name each keep their own row", async () => {
    const [siteB] = await db
        .insert(sites)
        .values({
            orgId,
            niceId: testId("site"),
            name: "site b",
            type: "newt"
        })
        .returning();
    const niceId = testId("res");
    await apply(blueprint(niceId, [{ name: "web", path: "/" }]));
    // The second site adds its own "web" target to the same resource.
    const targetsOnly = {
        "public-resources": {
            [niceId]: {
                targets: [
                    { name: "web", hostname: "b", port: 80, method: "http" }
                ]
            }
        }
    };
    const applyAsB = async () => {
        const parsed = ConfigSchema.parse(targetsOnly);
        await alertTransaction((tx) =>
            updatePublicResources(orgId, parsed, tx, siteB.siteId)
        );
    };
    await applyAsB();
    const first = await rows(niceId);
    assert.equal(first.length, 2);

    // Applying again from either site changes nothing.
    await apply(blueprint(niceId, [{ name: "web", path: "/" }]));
    await applyAsB();
    assert.deepEqual(await rows(niceId), first);
});
