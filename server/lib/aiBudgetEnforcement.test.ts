// Writes usage through the real recordUsage buffer into the dev database, then
// runs the real budget queries over it. Everything lives in one throwaway org.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
    aiBudgetBreachEvents,
    aiBudgets,
    aiModels,
    aiProviders,
    aiUsageRecords,
    db,
    logsDb,
    userOrgs,
    users,
    type AiBudget
} from "@server/db";
import {
    checkBudgets,
    recordUsage,
    shutdownUsageRecorder,
    sumUsageForBudget,
    type BudgetScopeContext
} from "@server/lib/aiBudgetEnforcement";
import { and, count, eq, gte, sql } from "drizzle-orm";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";

const HOUR_SEC = 60 * 60;
const DAY_SEC = 24 * HOUR_SEC;

const now = Date.now();
const nowSec = Math.floor(now / 1000);

let orgId: string;
const providers: Record<string, number> = {};
const models: Record<string, number> = {};
const testUserIds: string[] = [];

async function createProvider(niceId: string): Promise<number> {
    const [provider] = await db
        .insert(aiProviders)
        .values({
            orgId,
            name: niceId,
            niceId,
            type: "custom",
            authType: "none",
            createdAt: nowSec,
            updatedAt: nowSec
        })
        .returning({ providerId: aiProviders.providerId });
    return provider.providerId;
}

async function createModel(
    providerId: number,
    modelKey: string
): Promise<number> {
    const [model] = await db
        .insert(aiModels)
        .values({
            providerId,
            modelKey,
            name: modelKey,
            createdAt: nowSec,
            updatedAt: nowSec
        })
        .returning({ modelId: aiModels.modelId });
    return model.modelId;
}

type BudgetScope =
    | { providerId: number }
    | { modelId: number }
    | { userId: string }
    | Record<string, never>;

async function createBudget(
    scope: BudgetScope,
    period: AiBudget["period"],
    unit: AiBudget["unit"],
    amount: number,
    enforcement: AiBudget["enforcement"] = "hard"
): Promise<AiBudget> {
    const [budget] = await db
        .insert(aiBudgets)
        .values({
            orgId,
            ...scope,
            amount,
            unit,
            period,
            enforcement,
            createdAt: nowSec,
            updatedAt: nowSec
        })
        .returning();
    return budget;
}

async function createTestUser(label: string): Promise<string> {
    const userId = testId(`user-${label}`);
    await db.insert(users).values({
        userId,
        username: userId,
        email: `${userId}@example.com`,
        type: "internal",
        dateCreated: new Date().toISOString()
    });
    await db.insert(userOrgs).values({ userId, orgId });
    testUserIds.push(userId);
    return userId;
}

// Omitting ageSec leaves createdAt to recordUsage's own default, so the test
// covers the timestamp unit the production write path really stores.
function use(
    providerId: number,
    requestedModel: string,
    costUsd: number | null,
    tokens: number,
    ageSec?: number,
    userId: string | null = null
): Promise<void> {
    return recordUsage({
        orgId,
        providerId,
        resourceId: null,
        siteResourceId: null,
        userId,
        virtualApiKeyId: null,
        requestedModel,
        usage: {
            promptTokens: tokens,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            completionTokens: 0,
            reasoningTokens: 0,
            estimated: false
        },
        costUsd,
        createdAt: ageSec === undefined ? undefined : nowSec - ageSec
    });
}

function ctxFor(
    providerId: number,
    requestUserId: string | null = null
): BudgetScopeContext {
    return {
        orgId,
        providerId,
        requestedModel: "gpt-4o",
        resourceId: null,
        siteResourceId: null,
        roleIds: [],
        requestUserId,
        virtualApiKeyId: null
    };
}

async function breachCount(budgetId: number): Promise<number> {
    const [row] = await db
        .select({ count: count() })
        .from(aiBudgetBreachEvents)
        .where(eq(aiBudgetBreachEvents.budgetId, budgetId));
    return row.count;
}

before(async () => {
    orgId = await createTestOrg();

    const windows = (providers.windows = await createProvider("windows"));
    models.gptWildcard = await createModel(windows, "gpt-*");
    models.claudeExact = await createModel(windows, "claude-3");

    await use(windows, "gpt-4o", 1, 100);
    await use(windows, "gpt-4o-mini", 1, 100);
    await use(windows, "claude-3", 1, 100);
    await use(windows, "gpt-4o", null, 50); // unpriced request
    await use(windows, "gpt-4o", 4, 400, 2 * HOUR_SEC);
    await use(windows, "gpt-4o", 10, 1000, 2 * DAY_SEC);

    const boundary = (providers.boundary = await createProvider("boundary"));
    await use(boundary, "gpt-4o", 1, 100, DAY_SEC); // exactly on the cutoff
    await use(boundary, "gpt-4o", 5, 500, DAY_SEC + 1); // just outside it

    for (const name of ["over-hard", "under-hard", "over-soft"]) {
        providers[name] = await createProvider(name);
        await use(providers[name], "gpt-4o", 3, 300);
    }

    providers.expired = await createProvider("expired");
    await use(providers.expired, "gpt-4o", 10, 1000, 2 * DAY_SEC);

    await shutdownUsageRecorder();
});

after(async () => {
    if (!orgId) return;
    // On Postgres the logs database can be separate, so the org cascade
    // won't reach these rows.
    await logsDb.delete(aiUsageRecords).where(eq(aiUsageRecords.orgId, orgId));
    for (const userId of testUserIds) {
        await db.delete(users).where(eq(users.userId, userId));
    }
    await deleteTestOrg(orgId);
});

test("checkBudgets blocks hard budgets only, and records each breach once", async () => {
    const overHard = await createBudget(
        { providerId: providers["over-hard"] },
        "daily",
        "usd",
        2
    );
    await createBudget(
        { providerId: providers["under-hard"] },
        "daily",
        "usd",
        100
    );
    const overSoft = await createBudget(
        { providerId: providers["over-soft"] },
        "daily",
        "usd",
        2,
        "soft"
    );
    await createBudget({ providerId: providers.expired }, "daily", "usd", 2);

    const first = await checkBudgets(ctxFor(providers["over-hard"]));
    assert.equal(first.blocked, true, "over a hard budget must block");
    assert.equal(
        first.blockingBudget?.budgetId,
        overHard.budgetId,
        "the blocking budget must be the breached one"
    );
    // Still over budget: must block again without writing a second breach row.
    const second = await checkBudgets(ctxFor(providers["over-hard"]));
    assert.equal(second.blocked, true, "must keep blocking while over");
    assert.equal(
        await breachCount(overHard.budgetId),
        1,
        "a sustained breach must write one event (breach events are in ms)"
    );

    const under = await checkBudgets(ctxFor(providers["under-hard"]));
    assert.equal(under.blocked, false, "under budget must not block");

    const soft = await checkBudgets(ctxFor(providers["over-soft"]));
    assert.equal(soft.blocked, false, "soft budgets must never block");
    assert.equal(
        await breachCount(overSoft.budgetId),
        1,
        "soft breaches must be recorded"
    );

    const expired = await checkBudgets(ctxFor(providers.expired));
    assert.equal(
        expired.blocked,
        false,
        "usage older than the window must not count"
    );
});

// These all summed to 0 while the lower bound was in ms and createdAt was in
// seconds.
test("provider budgets sum usage over rolling windows", async () => {
    const sum = async (period: AiBudget["period"], unit: AiBudget["unit"]) =>
        sumUsageForBudget(
            await createBudget(
                { providerId: providers.windows },
                period,
                unit,
                1
            ),
            ctxFor(providers.windows),
            now
        );

    assert.equal(await sum("hourly", "usd"), 3, "hourly counts last hour");
    assert.equal(await sum("daily", "usd"), 7, "daily counts last 24h");
    assert.equal(await sum("weekly", "usd"), 17, "weekly counts last 7d");
    assert.equal(await sum("lifetime", "usd"), 17, "lifetime counts all");
    assert.equal(await sum("daily", "tokens"), 750, "token budgets use tokens");
});

// Model budgets match the requested model in JS, and a request with no known
// price must add 0 rather than poisoning the sum.
test("model budgets match the requested model", async () => {
    const sum = async (
        modelId: number,
        period: AiBudget["period"],
        unit: AiBudget["unit"]
    ) =>
        sumUsageForBudget(
            await createBudget({ modelId }, period, unit, 1),
            ctxFor(providers.windows),
            now
        );

    assert.equal(await sum(models.gptWildcard, "hourly", "usd"), 2);
    assert.equal(await sum(models.gptWildcard, "daily", "usd"), 6);
    assert.equal(await sum(models.gptWildcard, "daily", "tokens"), 650);
    assert.equal(await sum(models.claudeExact, "daily", "usd"), 1);
});

test("a window includes its cutoff and excludes the second before it", async () => {
    const budget = await createBudget(
        { providerId: providers.boundary },
        "daily",
        "usd",
        1
    );
    assert.equal(
        await sumUsageForBudget(budget, ctxFor(providers.boundary), now),
        1
    );
});

test("user budgets only sum that user's usage", async () => {
    const provider = await createProvider("user-budgets");
    const alice = await createTestUser("alice");
    const bob = await createTestUser("bob");

    await use(provider, "gpt-4o", 5, 500, undefined, alice);
    await use(provider, "gpt-4o", 1, 100, undefined, bob);
    await shutdownUsageRecorder();

    const sum = async (
        userId: string,
        unit: AiBudget["unit"],
        period: AiBudget["period"]
    ) =>
        sumUsageForBudget(
            await createBudget({ userId }, period, unit, 1),
            ctxFor(provider, userId),
            now
        );

    assert.equal(await sum(alice, "usd", "daily"), 5);
    assert.equal(await sum(alice, "tokens", "daily"), 500);
    assert.equal(await sum(bob, "usd", "daily"), 1);
    assert.equal(await sum(bob, "tokens", "daily"), 100);
});

test("checkBudgets applies user budgets to the requesting user only", async () => {
    const provider = await createProvider("user-budget-check");
    const alice = await createTestUser("check-alice");
    const bob = await createTestUser("check-bob");

    await use(provider, "gpt-4o", 5, 500, undefined, alice);
    await use(provider, "gpt-4o", 1, 100, undefined, bob);
    await shutdownUsageRecorder();

    const aliceBudget = await createBudget(
        { userId: alice },
        "daily",
        "usd",
        4
    );
    const bobBudget = await createBudget({ userId: bob }, "daily", "usd", 4);

    const asAlice = await checkBudgets(ctxFor(provider, alice));
    assert.equal(asAlice.blocked, true, "alice is over her own budget");
    assert.equal(asAlice.blockingBudget?.budgetId, aliceBudget.budgetId);
    assert.deepEqual(
        asAlice.budgets.map((b) => b.budgetId),
        [aliceBudget.budgetId],
        "only alice's budget may apply to alice's request"
    );

    const asBob = await checkBudgets(ctxFor(provider, bob));
    assert.equal(asBob.blocked, false, "bob is under his own budget");
    assert.deepEqual(
        asBob.budgets.map((b) => b.budgetId),
        [bobBudget.budgetId],
        "only bob's budget may apply to bob's request"
    );

    const anonymous = await checkBudgets(ctxFor(provider));
    assert.deepEqual(
        anonymous.budgets,
        [],
        "a request with no user must not pick up another user's budget"
    );
});

test("an unscoped budget applies to the whole org", async () => {
    const provider = await createProvider("org-wide");

    const orgWide = await createBudget({}, "daily", "usd", 1);

    const orgWideUsage = await sumUsageForBudget(
        orgWide,
        ctxFor(provider),
        now
    );

    // Ground truth, summed straight from the usage table: an org-wide budget
    // covers every provider in the org, not just the request's provider.
    const startSec = Math.floor((now - DAY_SEC * 1000) / 1000);
    const [row] = await logsDb
        .select({
            total: sql<number>`coalesce(sum(${aiUsageRecords.costUsd}), 0)`
        })
        .from(aiUsageRecords)
        .where(
            and(
                eq(aiUsageRecords.orgId, orgId),
                gte(aiUsageRecords.createdAt, startSec)
            )
        );
    assert.equal(orgWideUsage, Number(row.total));
    assert.ok(orgWideUsage > 0, "the fixture must have org usage to cover");

    const check = await checkBudgets(ctxFor(provider));
    assert.equal(check.blocked, true, "the org-wide budget is exceeded");
    assert.equal(check.blockingBudget?.budgetId, orgWide.budgetId);
});
