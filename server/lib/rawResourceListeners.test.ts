// Disabling a raw (TCP/UDP) resource must close its Newt listeners and
// enabling it must reopen them on new ports, against the dev database.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { db, newts, resources, sites, targets } from "@server/db";
import { eq, inArray } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { buildTargetConfigurationForNewtClient } from "@server/routers/newt/buildConfiguration";
import { listenableTargets } from "./rawResourceRules";
import {
    publishListenerChange,
    setRawResourceEnabled
} from "./rawResourceListeners";

const newtId = testId("newt");
let orgId: string;
let siteId: number;
let nextPort = 30000;

before(async () => {
    orgId = await createTestOrg();
    [{ siteId }] = await db
        .insert(sites)
        .values({
            orgId,
            niceId: testId("site"),
            name: "site",
            pubKey: testId("pub"),
            type: "newt"
        })
        .returning({ siteId: sites.siteId });
    await db.insert(newts).values({
        newtId,
        secretHash: "h",
        dateCreated: "2026-01-01",
        siteId
    });
});

after(async () => {
    await db.delete(newts).where(inArray(newts.newtId, [newtId]));
    if (orgId) await deleteTestOrg(orgId);
});

/** A resource with one enabled and one disabled target on the newt site. */
async function createResource(mode: "tcp" | "udp" | "http") {
    const [{ resourceId }] = await db
        .insert(resources)
        .values({ orgId, niceId: testId("res"), name: "res", mode })
        .returning({ resourceId: resources.resourceId });
    const rows = await db
        .insert(targets)
        .values(
            [true, false].map((enabled) => ({
                resourceId,
                siteId,
                ip: "10.1.1.1",
                port: 80,
                internalPort: nextPort++,
                enabled,
                mode
            }))
        )
        .returning();
    return { resourceId, rows };
}

async function ports(resourceId: number) {
    const rows = await db
        .select()
        .from(targets)
        .where(eq(targets.resourceId, resourceId))
        .orderBy(targets.targetId);
    return rows.map((r) => r.internalPort!);
}

/** The listen ports of this resource that a Newt sync would send. */
async function synced(resourceId: number) {
    const config = await buildTargetConfigurationForNewtClient(siteId);
    const own = await ports(resourceId);
    return [...config.tcpTargets, ...config.udpTargets]
        .map((t) => Number(t.split(":")[0]))
        .filter((port) => own.includes(port));
}

function fakeMessenger() {
    const calls: {
        action: "add" | "remove";
        newtId: string;
        ports: number[];
        protocol: string;
    }[] = [];
    const record =
        (action: "add" | "remove") =>
        async (
            id: string,
            list: { internalPort: number | null }[],
            _healthChecks: unknown[],
            protocol: string
        ) => {
            calls.push({
                action,
                newtId: id,
                ports: list.map((t) => t.internalPort!).sort((a, b) => a - b),
                protocol
            });
        };
    return {
        calls,
        messenger: {
            addTargets: record("add"),
            removeTargets: record("remove")
        }
    };
}

for (const mode of ["tcp", "udp"] as const) {
    test(`${mode}: each toggle flips once, and only enabling moves ports`, async () => {
        const { resourceId } = await createResource(mode);
        const original = await ports(resourceId);

        assert.equal(
            await setRawResourceEnabled(db, resourceId, true),
            undefined,
            "already enabled"
        );
        assert.deepEqual(await synced(resourceId), [original[0]]);

        const closed = await setRawResourceEnabled(db, resourceId, false);
        assert.ok(closed?.action === "close");
        assert.equal(closed.protocol, mode);
        assert.deepEqual(
            closed.targets.map((r) => r.internalPort).sort(),
            [...original].sort()
        );
        assert.equal(
            await setRawResourceEnabled(db, resourceId, false),
            undefined
        );
        assert.deepEqual(await ports(resourceId), original);
        assert.deepEqual(
            await synced(resourceId),
            [],
            "a reconnecting newt must not reopen a disabled resource"
        );

        assert.deepEqual(await setRawResourceEnabled(db, resourceId, true), {
            resourceId,
            protocol: mode,
            action: "open"
        });
        const rotated = await ports(resourceId);
        rotated.forEach((port, i) => assert.notEqual(port, original[i]));
        assert.equal(
            await setRawResourceEnabled(db, resourceId, true),
            undefined
        );
        assert.deepEqual(await ports(resourceId), rotated);
        assert.deepEqual(await synced(resourceId), [rotated[0]]);
    });
}

test("an http resource is left alone", async () => {
    const { resourceId } = await createResource("http");
    const original = await ports(resourceId);

    for (const enabled of [false, true, false]) {
        assert.equal(
            await setRawResourceEnabled(db, resourceId, enabled),
            undefined
        );
    }
    assert.deepEqual(await ports(resourceId), original);
    assert.deepEqual(await synced(resourceId), [original[0]]);
});

test("publishListenerChange closes every target and opens enabled ones", async () => {
    const { resourceId } = await createResource("udp");
    const [enabledPort, disabledPort] = await ports(resourceId);
    const { calls, messenger } = fakeMessenger();
    const before = await db
        .select()
        .from(targets)
        .where(eq(targets.resourceId, resourceId));
    const base = { resourceId, protocol: "udp" as const };

    // an edit after the disable must not change which ports are closed
    await db
        .update(targets)
        .set({ internalPort: nextPort++ })
        .where(eq(targets.targetId, before[1].targetId));
    await publishListenerChange(
        { ...base, action: "close", targets: before },
        messenger
    );
    await publishListenerChange({ ...base, action: "open" }, messenger);

    assert.deepEqual(calls, [
        {
            action: "remove",
            newtId,
            ports: [enabledPort, disabledPort].sort((a, b) => a - b),
            protocol: "udp"
        },
        { action: "add", newtId, ports: [enabledPort], protocol: "udp" }
    ]);
});

test("publishListenerChange does not throw when sending fails", async () => {
    const { resourceId } = await createResource("tcp");
    const fail = async () => {
        throw new Error("offline");
    };

    await publishListenerChange(
        { resourceId, protocol: "tcp", action: "open" },
        { addTargets: fail, removeTargets: fail }
    );
});

test("listenableTargets is empty only for a disabled raw resource", () => {
    const list = [1];
    for (const mode of ["tcp", "udp"]) {
        assert.deepEqual(listenableTargets({ mode, enabled: false }, list), []);
        assert.equal(listenableTargets({ mode, enabled: true }, list), list);
    }
    assert.equal(
        listenableTargets({ mode: "http", enabled: false }, list),
        list
    );
    assert.equal(listenableTargets(undefined, list), list);
});

test("a late open does not reopen a resource disabled in the meantime", async () => {
    const { resourceId } = await createResource("udp");
    await setRawResourceEnabled(db, resourceId, false);
    const { calls, messenger } = fakeMessenger();

    // an enable whose message is only sent after a later disable committed
    await publishListenerChange(
        { resourceId, protocol: "udp", action: "open" },
        messenger
    );

    assert.deepEqual(calls, []);
});
