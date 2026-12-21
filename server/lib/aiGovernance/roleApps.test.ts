import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { planRoleLists, roleAppsFromLists, type RoleList } from "./roleApps";

function list(
    aiAppListId: number,
    kind: "block" | "guard" | "gateway",
    apps: string[],
    extra: Partial<RoleList> = {}
): RoleList {
    return {
        aiAppListId,
        mode: kind === "block" ? "block" : "regulate",
        routing: kind === "gateway" ? "gateway" : "device",
        gatewaySiteResourceId: kind === "gateway" ? 9 : null,
        apps: JSON.stringify(apps),
        roleCount: 1,
        ...extra
    };
}

describe("roleAppsFromLists", () => {
    test("each list's apps get the list's state", () => {
        const result = roleAppsFromLists([
            list(1, "block", ["cursor"]),
            list(2, "guard", ["claude-code"]),
            list(3, "gateway", ["codex-cli"])
        ]);
        assert.deepEqual(result.apps, {
            cursor: "block",
            "claude-code": "guard",
            "codex-cli": "gateway"
        });
        assert.equal(result.gatewaySiteResourceId, 9);
    });

    test("block beats gateway, which beats guard", () => {
        const result = roleAppsFromLists([
            list(1, "guard", ["claude-code", "codex-cli"]),
            list(2, "gateway", ["claude-code", "codex-cli"]),
            list(3, "block", ["codex-cli"])
        ]);
        assert.deepEqual(result.apps, {
            "claude-code": "gateway",
            "codex-cli": "block"
        });
    });

    test("the lowest gateway list with a gateway picks it", () => {
        const result = roleAppsFromLists([
            list(5, "gateway", ["codex-cli"], { gatewaySiteResourceId: 2 }),
            list(4, "gateway", ["claude-code"], {
                gatewaySiteResourceId: null
            })
        ]);
        assert.equal(result.gatewaySiteResourceId, 2);
    });

    test("unknown apps are dropped", () => {
        const result = roleAppsFromLists([list(1, "block", ["not-an-app"])]);
        assert.deepEqual(result.apps, {});
    });
});

describe("planRoleLists", () => {
    test("a role with no lists gets one per state used", () => {
        const plan = planRoleLists([], {
            apps: { cursor: "block", "codex-cli": "gateway" },
            gatewaySiteResourceId: 3
        });
        assert.deepEqual(plan, {
            update: [],
            create: [
                {
                    kind: "block",
                    apps: ["cursor"],
                    gatewaySiteResourceId: null
                },
                {
                    kind: "gateway",
                    apps: ["codex-cli"],
                    gatewaySiteResourceId: 3
                }
            ],
            remove: [],
            unlink: []
        });
    });

    test("the role's own lists are reused, emptied ones removed", () => {
        const plan = planRoleLists(
            [list(1, "block", ["cursor"]), list(2, "guard", ["claude-code"])],
            { apps: { "claude-code": "block" }, gatewaySiteResourceId: null }
        );
        assert.deepEqual(plan.update, [
            {
                aiAppListId: 1,
                apps: ["claude-code"],
                gatewaySiteResourceId: null
            }
        ]);
        assert.deepEqual(plan.create, []);
        assert.deepEqual(plan.remove, [2]);
        assert.deepEqual(plan.unlink, []);
    });

    test("extra lists of the same state are merged into the first", () => {
        const plan = planRoleLists(
            [list(7, "block", ["cursor"]), list(3, "block", ["perplexity"])],
            {
                apps: { cursor: "block", perplexity: "block" },
                gatewaySiteResourceId: null
            }
        );
        assert.deepEqual(plan.update, [
            {
                aiAppListId: 3,
                apps: ["cursor", "perplexity"],
                gatewaySiteResourceId: null
            }
        ]);
        assert.deepEqual(plan.remove, [7]);
    });

    test("lists shared with other roles are unlinked, not changed", () => {
        const plan = planRoleLists(
            [list(1, "block", ["cursor"], { roleCount: 3 })],
            { apps: { cursor: "block" }, gatewaySiteResourceId: null }
        );
        assert.deepEqual(plan.unlink, [1]);
        assert.deepEqual(plan.remove, []);
        assert.deepEqual(plan.update, []);
        assert.deepEqual(plan.create, [
            { kind: "block", apps: ["cursor"], gatewaySiteResourceId: null }
        ]);
    });

    test("the gateway list gets the new gateway", () => {
        const plan = planRoleLists([list(1, "gateway", ["codex-cli"])], {
            apps: { "codex-cli": "gateway" },
            gatewaySiteResourceId: 12
        });
        assert.deepEqual(plan.update, [
            {
                aiAppListId: 1,
                apps: ["codex-cli"],
                gatewaySiteResourceId: 12
            }
        ]);
    });

    test("no apps removes every list of the role", () => {
        const plan = planRoleLists(
            [list(1, "block", ["cursor"]), list(2, "gateway", ["codex-cli"])],
            { apps: {}, gatewaySiteResourceId: null }
        );
        assert.deepEqual(plan.remove.sort(), [1, 2]);
        assert.deepEqual(plan.create, []);
        assert.deepEqual(plan.update, []);
    });
});
