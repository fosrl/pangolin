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

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { devicePostureProfiles, db, orgs } from "@server/db";
import { eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg } from "@test/db";
import { getDevicePosturePolicy } from "./devicePosture";

let orgId: string;
before(async () => {
    orgId = await createTestOrg();
});
after(async () => {
    if (orgId) await deleteTestOrg(orgId);
});

test("an org starts with no posture requirements", async () => {
    assert.deepEqual(await getDevicePosturePolicy(orgId), {
        enabled: false,
        profiles: []
    });
    assert.equal(await getDevicePosturePolicy(`${orgId}-missing`), null);
});

test("saved profiles load in a fixed order, without unknown requirements", async () => {
    await db
        .update(orgs)
        .set({ requireDevicePosture: true })
        .where(eq(orgs.orgId, orgId));
    await db.insert(devicePostureProfiles).values([
        { orgId, platform: "windows", minOsVersion: null },
        {
            orgId,
            platform: "macos",
            minOsVersion: "15.0",
            requirements: '["firewallEnabled","removedCheck","diskEncrypted"]'
        }
    ]);
    assert.deepEqual(await getDevicePosturePolicy(orgId), {
        enabled: true,
        profiles: [
            {
                platform: "macos",
                minOsVersion: "15.0",
                requirements: ["diskEncrypted", "firewallEnabled"]
            },
            { platform: "windows", minOsVersion: null, requirements: [] }
        ]
    });
});
