import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { TierFeature } from "@server/lib/billing/tierMatrix";
import { paidField, paidFieldsOf } from "./paidFields";
import {
    paidFieldsMessage,
    paidValueChanges,
    planPaidFields,
    type PaidFieldMarker
} from "./paidFieldRules";

const approvals: PaidFieldMarker = {
    feature: TierFeature.DeviceApprovals,
    label: "Device approvals",
    off: [false, null]
};
const ssh: PaidFieldMarker = {
    feature: TierFeature.RoleBasedSSHControls,
    label: "Role-based SSH controls",
    off: [[]]
};
const autoUpdate: PaidFieldMarker = {
    feature: TierFeature.NewtAutoUpdate,
    label: "Site auto-update",
    off: [false, null],
    whenUnlicensed: false
};
const fields = {
    requireDeviceApproval: approvals,
    sshUnixGroups: ssh,
    autoUpdateEnabled: autoUpdate
};
const unlicensed = () => false;

describe("planPaidFields", () => {
    test("refuses turning on an unlicensed feature", () => {
        const plan = planPaidFields({
            body: { requireDeviceApproval: true, description: "x" },
            fields,
            isLicensed: unlicensed,
            current: { requireDeviceApproval: false }
        });
        assert.deepEqual(
            plan.blocked.map((b) => b.field),
            ["requireDeviceApproval"]
        );
    });

    test("drops a paid field sent with the value it already has", () => {
        const plan = planPaidFields({
            body: { requireDeviceApproval: true, sshUnixGroups: ["wheel"] },
            fields,
            isLicensed: unlicensed,
            // stored as JSON text
            current: {
                requireDeviceApproval: true,
                sshUnixGroups: '["wheel"]'
            }
        });
        assert.deepEqual(plan.blocked, []);
        assert.deepEqual(plan.drop, ["requireDeviceApproval", "sshUnixGroups"]);
    });

    test("allows turning an unlicensed feature off", () => {
        const plan = planPaidFields({
            body: { requireDeviceApproval: false, sshUnixGroups: [] },
            fields,
            isLicensed: unlicensed,
            current: {
                requireDeviceApproval: true,
                sshUnixGroups: '["wheel"]'
            }
        });
        assert.deepEqual(plan.blocked, []);
        assert.deepEqual(plan.drop, []);
    });

    test("compares against the off values on create", () => {
        const off = planPaidFields({
            body: { requireDeviceApproval: false },
            fields,
            isLicensed: unlicensed
        });
        assert.deepEqual(off.blocked, []);
        const on = planPaidFields({
            body: { requireDeviceApproval: true },
            fields,
            isLicensed: unlicensed
        });
        assert.equal(on.blocked.length, 1);
    });

    test("leaves licensed features alone", () => {
        const plan = planPaidFields({
            body: { requireDeviceApproval: true, autoUpdateEnabled: true },
            fields,
            isLicensed: () => true,
            current: { requireDeviceApproval: false }
        });
        assert.deepEqual(plan, { blocked: [], drop: [], force: {} });
    });

    test("keeps a whenUnlicensed feature off, even when not sent", () => {
        const plan = planPaidFields({
            body: { name: "x" },
            fields,
            isLicensed: unlicensed,
            current: { autoUpdateEnabled: true }
        });
        assert.deepEqual(plan.force, { autoUpdateEnabled: false });
        assert.deepEqual(plan.blocked, []);
    });
});

describe("paidValueChanges", () => {
    test("treats null and undefined as the same, arrays by value", () => {
        assert.equal(paidValueChanges(null, undefined), false);
        assert.equal(paidValueChanges(["a"], '["a"]'), false);
        assert.equal(paidValueChanges(["a"], '["b"]'), true);
        assert.equal(paidValueChanges(0, null), true);
    });
});

describe("paidFieldsMessage", () => {
    test("names the fields, their feature and the plan", () => {
        const message = paidFieldsMessage(
            [
                { field: "sshSudoMode", marker: ssh },
                { field: "sshUnixGroups", marker: ssh },
                { field: "requireDeviceApproval", marker: approvals }
            ],
            "oss"
        );
        assert.match(
            message,
            /sshSudoMode, sshUnixGroups \(Role-based SSH controls\); requireDeviceApproval \(Device approvals\)/
        );
        assert.match(message, /Enterprise Edition/);
        assert.match(message, /Nothing was changed\.$/);
    });
});

describe("paidField", () => {
    test("marks fields in the schema, through wrappers and refinements", () => {
        const schema = z
            .strictObject({
                name: z.string().optional(),
                requireDeviceApproval: paidField(
                    z.boolean().optional(),
                    approvals
                ),
                sshUnixGroups: paidField(z.array(z.string()), ssh).optional()
            })
            .refine((d) => Object.keys(d).length > 0);
        assert.deepEqual(paidFieldsOf(schema), {
            requireDeviceApproval: approvals,
            sshUnixGroups: ssh
        });
    });

    test("adds the plan to the field's description", () => {
        const field = paidField(
            z.boolean().optional().describe("Hold new devices."),
            approvals
        );
        assert.match(
            field.description ?? "",
            /^Hold new devices\. Paid feature \(Device approvals\)/
        );
        assert.match(
            JSON.stringify(z.toJSONSchema(z.object({ field }))),
            /Paid feature \(Device approvals\)/
        );
    });
});
