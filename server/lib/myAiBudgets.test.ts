// Runs listMyAiBudgets against real budget and usage rows in one throwaway
// org: two users, their own keys and roles, and a pooled provider budget.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { inArray, eq } from "drizzle-orm";
import {
    aiBudgets,
    aiProviders,
    aiUsageRecords,
    db,
    logsDb,
    roles,
    userOrgRoles,
    users,
    virtualApiKeys,
    type AiBudget
} from "@server/db";
import {
    recordUsage,
    shutdownUsageRecorder
} from "@server/lib/aiBudgetEnforcement";
import { listMyAiBudgets } from "@server/lib/myAiBudgets";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";

const DAY_SEC = 24 * 60 * 60;
const nowSec = Math.floor(Date.now() / 1000);

let orgId: string;
let providerId: number;
const userIds: string[] = [];
const keys: Record<string, string> = {};
const budgets: Record<string, AiBudget> = {};

async function createRole(name: string, members: string[]): Promise<number> {
    const [role] = await db
        .insert(roles)
        .values({ orgId, name })
        .returning({ roleId: roles.roleId });
    if (members.length > 0) {
        await db.insert(userOrgRoles).values(
            members.map((userId) => ({
                userId,
                orgId,
                roleId: role.roleId
            }))
        );
    }
    return role.roleId;
}

async function createUser(): Promise<string> {
    const userId = testId("user");
    await db.insert(users).values({
        userId,
        username: userId,
        type: "internal",
        dateCreated: new Date().toISOString()
    });
    userIds.push(userId);
    return userId;
}

async function createKey(
    userId: string,
    kind: "user" | "manual"
): Promise<string> {
    const virtualApiKeyId = testId("vk");
    await db.insert(virtualApiKeys).values({
        virtualApiKeyId,
        orgId,
        kind,
        userId,
        token: "unused",
        lastChars: "abcd",
        createdAt: Date.now()
    });
    return virtualApiKeyId;
}

async function createBudget(
    scope:
        | { virtualApiKeyId: string }
        | { providerId: number }
        | { roleId: number },
    unit: AiBudget["unit"],
    period: AiBudget["period"],
    amount: number,
    enabled = true
): Promise<AiBudget> {
    const [budget] = await db
        .insert(aiBudgets)
        .values({
            orgId,
            ...scope,
            amount,
            unit,
            period,
            enabled,
            createdAt: nowSec,
            updatedAt: nowSec
        })
        .returning();
    return budget;
}

function use(
    virtualApiKeyId: string | null,
    costUsd: number,
    tokens: number,
    ageSec = 0,
    userId: string | null = null
): Promise<void> {
    return recordUsage({
        orgId,
        providerId,
        resourceId: null,
        siteResourceId: null,
        userId,
        virtualApiKeyId,
        requestedModel: "gpt-4o",
        usage: {
            promptTokens: tokens,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            completionTokens: 0,
            reasoningTokens: 0,
            estimated: false
        },
        costUsd,
        createdAt: nowSec - ageSec
    });
}

before(async () => {
    orgId = await createTestOrg();

    const [provider] = await db
        .insert(aiProviders)
        .values({
            orgId,
            name: "provider",
            niceId: testId("provider"),
            type: "custom",
            authType: "none",
            createdAt: nowSec,
            updatedAt: nowSec
        })
        .returning({ providerId: aiProviders.providerId });
    providerId = provider.providerId;

    const me = await createUser();
    const someoneElse = await createUser();
    keys.identity = await createKey(me, "user");
    keys.manual = await createKey(me, "manual");
    keys.other = await createKey(someoneElse, "user");

    budgets.identityUsd = await createBudget(
        { virtualApiKeyId: keys.identity },
        "usd",
        "monthly",
        100
    );
    budgets.manualTokens = await createBudget(
        { virtualApiKeyId: keys.manual },
        "tokens",
        "daily",
        500
    );
    budgets.disabled = await createBudget(
        { virtualApiKeyId: keys.identity },
        "usd",
        "daily",
        5,
        false
    );
    budgets.other = await createBudget(
        { virtualApiKeyId: keys.other },
        "usd",
        "monthly",
        100
    );
    budgets.pooled = await createBudget({ providerId }, "usd", "monthly", 1000);

    const sharedRole = await createRole("Engineering", [me, someoneElse]);
    const otherRole = await createRole("Finance", [someoneElse]);
    await createRole("Empty", []);
    budgets.sharedRole = await createBudget(
        { roleId: sharedRole },
        "usd",
        "monthly",
        200
    );
    budgets.otherRole = await createBudget(
        { roleId: otherRole },
        "usd",
        "monthly",
        200
    );

    await use(keys.identity, 20, 100);
    await use(keys.identity, 6, 100, 2 * DAY_SEC);
    await use(keys.identity, 50, 100, 40 * DAY_SEC); // outside the 30 days
    await use(keys.manual, 1, 300);
    await use(keys.manual, 1, 400, 2 * DAY_SEC); // outside the 24 hours
    await use(keys.other, 99, 100);
    await use(null, 10, 100, 0, me);
    await use(null, 15, 100, 0, someoneElse);

    await shutdownUsageRecorder();
});

after(async () => {
    if (!orgId) return;
    await logsDb.delete(aiUsageRecords).where(eq(aiUsageRecords.orgId, orgId));
    await deleteTestOrg(orgId);
    if (userIds.length > 0) {
        await db.delete(users).where(inArray(users.userId, userIds));
    }
});

test("returns enabled budgets on the user's own keys and roles only", async () => {
    const { budgets: result } = await listMyAiBudgets(orgId, userIds[0]);
    assert.deepEqual(
        result.map((b) => b.budgetId),
        [
            budgets.identityUsd.budgetId,
            budgets.manualTokens.budgetId,
            budgets.sharedRole.budgetId
        ]
    );
});

test("marks key budgets as the user's own and role budgets as shared", async () => {
    const { budgets: result } = await listMyAiBudgets(orgId, userIds[0]);
    const byId = new Map(result.map((b) => [b.budgetId, b]));

    const identity = byId.get(budgets.identityUsd.budgetId);
    assert.equal(identity?.shared, false);
    assert.equal(
        identity?.scope === "virtualApiKey" && identity.personal,
        true
    );

    const manual = byId.get(budgets.manualTokens.budgetId);
    assert.equal(manual?.scope === "virtualApiKey" && manual.personal, false);

    const role = byId.get(budgets.sharedRole.budgetId);
    assert.equal(role?.shared, true);
    assert.equal(role?.scope === "role" && role.roleName, "Engineering");
});

test("role budgets report the whole role's usage", async () => {
    const { budgets: result } = await listMyAiBudgets(orgId, userIds[0]);
    const role = result.find((b) => b.budgetId === budgets.sharedRole.budgetId);
    // Both members' requests count toward the pooled budget.
    assert.equal(role?.used, 25);
    assert.equal(role?.remaining, 175);
});

test("reports usage within each budget's window and what remains", async () => {
    const { budgets: result } = await listMyAiBudgets(orgId, userIds[0]);
    const byId = new Map(result.map((b) => [b.budgetId, b]));

    const identity = byId.get(budgets.identityUsd.budgetId);
    assert.equal(identity?.used, 26);
    assert.equal(identity?.remaining, 74);

    const manual = byId.get(budgets.manualTokens.budgetId);
    assert.equal(manual?.unit, "tokens");
    assert.equal(manual?.used, 300);
    assert.equal(manual?.remaining, 200);
});

test("each key's headroom combines its own budgets with the user's role budgets", async () => {
    const { keys: result } = await listMyAiBudgets(orgId, userIds[0]);
    const headroom = new Map(
        result.map((k) => [k.virtualApiKeyId, k.headroom])
    );

    // $74 left on the key is tighter than $175 left on the role.
    assert.deepEqual(headroom.get(keys.identity), [
        {
            unit: "usd",
            remaining: 74,
            limitingBudgetId: budgets.identityUsd.budgetId
        }
    ]);
    // The manual key only has a token budget, so the role sets its USD line.
    assert.deepEqual(headroom.get(keys.manual), [
        {
            unit: "usd",
            remaining: 175,
            limitingBudgetId: budgets.sharedRole.budgetId
        },
        {
            unit: "tokens",
            remaining: 200,
            limitingBudgetId: budgets.manualTokens.budgetId
        }
    ]);
});

test("never reports less than zero remaining", async () => {
    await db
        .update(aiBudgets)
        .set({ amount: 50 })
        .where(eq(aiBudgets.budgetId, budgets.other.budgetId));
    const { budgets: result, keys: keyHeadroom } = await listMyAiBudgets(
        orgId,
        userIds[1]
    );
    const over = result.find((b) => b.budgetId === budgets.other.budgetId);
    assert.ok(over);
    assert.equal(over.used, 99);
    assert.equal(over.remaining, 0);
    assert.equal(
        keyHeadroom.find((k) => k.virtualApiKeyId === keys.other)?.headroom[0]
            .remaining,
        0
    );
});

test("returns nothing for a user with no keys or roles in the org", async () => {
    assert.deepEqual(await listMyAiBudgets(orgId, testId("nobody")), {
        budgets: [],
        keys: []
    });
});
