/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import { after, before, mock, test } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import { clients, currentFingerprint, db, olms, users } from "@server/db";
import { eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";
import { getClientHistory } from "@server/routers/client/getClientHistory";
import { listUserDevices } from "@server/routers/client/listUserDevices";
import { handleFingerprintInsertion } from "@server/routers/olm/fingerprintingUtils";
import license from "#private/license/license";
import {
    checkDevicePosture,
    getStoredDevicePostures
} from "#private/lib/devicePosture";
import {
    getDevicePosturePolicy,
    testDevicePosturePolicy,
    updateDevicePosturePolicy
} from "./index";

type Handler = (req: Request, res: Response, next: any) => Promise<any>;

let orgId: string;
let clientId: number;
let licensed = true;
const userId = testId("user");
const olmId = testId("olm");

const macProfile = {
    platform: "macos",
    minOsVersion: "15.0",
    requirements: ["firewallEnabled"]
};
const mac = { platform: "macos", osVersion: "15.2.0" };

/** Runs a handler and returns its data, or the error it passed to next(). */
async function call(handler: Handler, body?: unknown, req: object = {}) {
    let status = 0;
    let data: any;
    let error: any;
    const res = {
        status(code: number) {
            status = code;
            return this;
        },
        send(payload: any) {
            data = payload.data;
            return this;
        },
        json(payload: any) {
            return this.send(payload);
        }
    };
    await handler(
        { params: { orgId }, query: {}, body, ...req } as unknown as Request,
        res as unknown as Response,
        (e: any) => {
            error = e;
        }
    );
    return { status: error?.status ?? status, data, error };
}

before(async () => {
    mock.method(license, "isUnlocked", async () => licensed);
    orgId = await createTestOrg();
    await db.insert(users).values({
        userId,
        username: userId,
        type: "internal",
        dateCreated: new Date().toISOString()
    });
    await db.insert(olms).values({
        olmId,
        userId,
        secretHash: "x",
        dateCreated: new Date().toISOString()
    });
    const [client] = await db
        .insert(clients)
        .values({
            orgId,
            userId,
            olmId,
            niceId: "device",
            name: "device",
            subnet: "100.90.0.1/24",
            type: "olm"
        })
        .returning();
    clientId = client.clientId;
    await db.insert(currentFingerprint).values({
        olmId,
        firstSeen: 1,
        lastSeen: 1,
        lastCollectedAt: 1,
        ...mac,
        firewallEnabled: false
    });
});

after(async () => {
    if (orgId) await deleteTestOrg(orgId);
    await db.delete(olms).where(eq(olms.olmId, olmId));
    await db.delete(users).where(eq(users.userId, userId));
    mock.restoreAll();
});

test("every device may connect while the policy is off", async () => {
    assert.deepEqual(
        await checkDevicePosture({ orgId, fingerprint: {}, postures: {} }),
        { allowed: true }
    );
    assert.equal(await getStoredDevicePostures(orgId), null);
});

test("invalid profiles are refused", async () => {
    for (const profiles of [
        [macProfile, macProfile],
        [{ platform: "linux", minOsVersion: "24.04" }],
        [{ platform: "ios", requirements: ["diskEncrypted"] }],
        [{ platform: "macos", minOsVersion: "Sequoia" }],
        [{ platform: "macos", minOsVersion: "" }],
        // would block every device: clients report 10.0.<build>
        [{ platform: "windows", minOsVersion: "22631" }],
        [{ platform: "windows", minOsVersion: "10.0.22631.4000" }]
    ]) {
        const res = await call(updateDevicePosturePolicy, { profiles });
        assert.equal(res.status, 400, JSON.stringify(profiles));
    }
});

test("the policy can't be turned on without an operating system", async () => {
    const res = await call(updateDevicePosturePolicy, { enabled: true });
    assert.equal(res.status, 400);
});

test("testing profiles counts devices and saves nothing", async () => {
    const res = await call(testDevicePosturePolicy, { profiles: [macProfile] });
    assert.equal(res.data.totalDevices, 1);
    assert.equal(res.data.blockedDevices, 1);
    assert.deepEqual(
        res.data.devices.map((d: any) => [d.clientId, d.failedChecks]),
        [[clientId, ["firewallEnabled"]]]
    );

    // counted, but not listed for someone who can't see the device
    const other = await call(
        testDevicePosturePolicy,
        { profiles: [macProfile] },
        { user: { userId: testId("other") }, userOrgRoleIds: [] }
    );
    assert.equal(other.data.blockedDevices, 1);
    assert.deepEqual(other.data.devices, []);

    const policy = await call(getDevicePosturePolicy);
    assert.deepEqual(policy.data, { enabled: false, profiles: [] });
});

test("a saved policy refuses devices that don't meet it", async () => {
    const saved = await call(updateDevicePosturePolicy, {
        enabled: true,
        profiles: [macProfile]
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.data, { enabled: true, profiles: [macProfile] });

    const refused = await checkDevicePosture({
        orgId,
        fingerprint: mac,
        postures: { firewallEnabled: false }
    });
    assert.ok(!refused.allowed);
    assert.equal(refused.error.code, "ORG_ACCESS_POLICY_DEVICE_POSTURE");
    assert.deepEqual(
        refused.error.checks.map((c) => c.id),
        ["firewallEnabled"]
    );

    assert.deepEqual(
        await checkDevicePosture({
            orgId,
            fingerprint: mac,
            postures: { firewallEnabled: true }
        }),
        { allowed: true }
    );
});

async function listed(posture?: string) {
    const { data } = await call(listUserDevices, undefined, {
        query: { posture }
    });
    assert.equal(data.devices.length, data.pagination.total);
    return data.devices.map((d: any) => d.postureStatus);
}

test("devices can be listed by whether they meet the policy", async () => {
    assert.deepEqual(await listed(), ["failing"]);
    assert.deepEqual(await listed("failing"), ["failing"]);
    assert.deepEqual(await listed("passing"), []);

    // never connected, so there is nothing to judge
    const [silent] = await db
        .insert(clients)
        .values({
            orgId,
            userId,
            niceId: "silent",
            name: "silent",
            subnet: "100.90.0.2/24",
            type: "olm"
        })
        .returning();
    assert.deepEqual(await listed("unknown"), ["unknown"]);
    assert.deepEqual(await listed("failing"), ["failing"]);
    await db.delete(clients).where(eq(clients.clientId, silent.clientId));
});

test("the history lists what changed, posture only with a license", async () => {
    const [olm] = await db.select().from(olms).where(eq(olms.olmId, olmId));
    const report = (osVersion: string, firewallEnabled: boolean) =>
        handleFingerprintInsertion(
            olm,
            { platform: "macos", osVersion },
            { firewallEnabled }
        );
    await report("15.2.0", false);
    await report("15.2.0", true);
    await report("15.2.0", true); // no change, not recorded
    await report("15.3.0", false);

    const history = async (query = {}) =>
        (
            await call(getClientHistory, undefined, {
                params: { clientId: String(clientId) },
                query
            })
        ).data;
    const all = await history();
    assert.deepEqual(
        all.history.map((h: any) => (h.earliest ? "earliest" : h.changes)),
        [
            [
                { field: "osVersion", from: "15.2.0", to: "15.3.0" },
                { field: "firewallEnabled", from: true, to: false }
            ],
            [{ field: "firewallEnabled", from: false, to: true }],
            "earliest"
        ]
    );

    const second = await history({ page: "2", pageSize: "1" });
    assert.equal(second.pagination.total, 3);
    assert.deepEqual(second.history, [all.history[1]]);

    licensed = false;
    const unlicensed = await history();
    licensed = true;
    assert.deepEqual(
        unlicensed.history.flatMap((h: any) => h.changes),
        [{ field: "osVersion", from: "15.2.0", to: "15.3.0" }]
    );
});

test("without a license nothing is enforced and it can only be turned off", async () => {
    licensed = false;
    assert.deepEqual(
        await checkDevicePosture({ orgId, fingerprint: {}, postures: {} }),
        { allowed: true }
    );
    assert.deepEqual(await listed(), ["none"]);
    assert.deepEqual(await listed("failing"), []);
    const changed = await call(updateDevicePosturePolicy, {
        profiles: [{ ...macProfile, minOsVersion: "14.0" }]
    });
    assert.equal(changed.status, 403);

    const off = await call(updateDevicePosturePolicy, {
        enabled: false,
        profiles: [macProfile]
    });
    assert.equal(off.status, 200);
    assert.deepEqual(off.data, { enabled: false, profiles: [macProfile] });
});
