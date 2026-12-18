import { and, asc, eq, inArray, or, type SQL } from "drizzle-orm";
import {
    aiBudgets,
    db,
    roles,
    userOrgRoles,
    virtualApiKeys,
    type AiBudget
} from "@server/db";
import { getBudgetUsage } from "@server/lib/aiBudgetEnforcement";

export type AiBudgetUsageBase = {
    budgetId: number;
    amount: number;
    unit: AiBudget["unit"];
    period: AiBudget["period"];
    enforcement: AiBudget["enforcement"];
    used: number;
    remaining: number;
};

// What a budget is on. Everything except a key budget is a pool shared with
// other people, so its `used` includes their requests too.
export type AiBudgetSubject =
    | {
          scope: "virtualApiKey";
          virtualApiKeyId: string;
          keyName: string | null;
          personal: boolean;
      }
    | { scope: "role"; roleId: number; roleName: string }
    | { scope: "resource" }
    | { scope: "provider"; providerId: number; providerName: string }
    | {
          scope: "model";
          modelId: number;
          modelKey: string;
          providerName: string;
      };

export type AiBudgetView = AiBudgetUsageBase &
    AiBudgetSubject & {
        shared: boolean;
    };

/**
 * How much more can be used, in one unit, before a hard budget blocks
 * requests: the smallest amount left across the hard budgets that apply,
 * and the budget that sets it.
 */
export type AiBudgetHeadroom = {
    unit: AiBudget["unit"];
    remaining: number;
    limitingBudgetId: number;
};

/**
 * A budget's limits plus its current usage, read from the same cache
 * enforcement uses so the numbers match what the gateway enforces.
 */
export async function withBudgetUsage(
    budget: AiBudget,
    now: number
): Promise<AiBudgetUsageBase> {
    const used = await getBudgetUsage(budget, { orgId: budget.orgId }, now);
    return {
        budgetId: budget.budgetId,
        amount: budget.amount,
        unit: budget.unit,
        period: budget.period,
        enforcement: budget.enforcement,
        used,
        remaining: Math.max(0, budget.amount - used)
    };
}

export function toBudgetView(
    base: AiBudgetUsageBase,
    subject: AiBudgetSubject
): AiBudgetView {
    return {
        ...base,
        ...subject,
        shared: subject.scope !== "virtualApiKey"
    };
}

/**
 * One entry per unit that has a hard budget among `budgets`, USD first.
 * Soft budgets never block, so they don't count. Dollars and tokens can't
 * be combined because a dollar buys a different number of tokens on each
 * model.
 */
export function summarizeHeadroom(
    budgets: AiBudgetUsageBase[]
): AiBudgetHeadroom[] {
    const tightest = new Map<AiBudget["unit"], AiBudgetUsageBase>();
    for (const budget of budgets) {
        if (budget.enforcement !== "hard") {
            continue;
        }
        const current = tightest.get(budget.unit);
        if (!current || budget.remaining < current.remaining) {
            tightest.set(budget.unit, budget);
        }
    }

    const units: AiBudget["unit"][] = ["usd", "tokens"];
    return units.flatMap((unit) => {
        const budget = tightest.get(unit);
        return budget
            ? [
                  {
                      unit,
                      remaining: budget.remaining,
                      limitingBudgetId: budget.budgetId
                  }
              ]
            : [];
    });
}

export type UserKey = {
    virtualApiKeyId: string;
    name: string | null;
    personal: boolean;
};

/**
 * The user's own keys in the org, plus the enabled budgets on those keys
 * and on the roles the user holds, with usage.
 */
export async function listUserBudgetViews(
    orgId: string,
    userId: string,
    now: number
): Promise<{
    keys: UserKey[];
    keyBudgets: AiBudgetView[];
    roleBudgets: AiBudgetView[];
}> {
    const [keyRows, userRoles] = await Promise.all([
        db
            .select({
                virtualApiKeyId: virtualApiKeys.virtualApiKeyId,
                name: virtualApiKeys.name,
                kind: virtualApiKeys.kind
            })
            .from(virtualApiKeys)
            .where(
                and(
                    eq(virtualApiKeys.orgId, orgId),
                    eq(virtualApiKeys.userId, userId)
                )
            ),
        db
            .select({ roleId: roles.roleId, name: roles.name })
            .from(userOrgRoles)
            .innerJoin(roles, eq(roles.roleId, userOrgRoles.roleId))
            .where(
                and(
                    eq(userOrgRoles.orgId, orgId),
                    eq(userOrgRoles.userId, userId)
                )
            )
    ]);

    const keys: UserKey[] = keyRows.map((k) => ({
        virtualApiKeyId: k.virtualApiKeyId,
        name: k.name,
        personal: k.kind === "user"
    }));

    const scopes: SQL[] = [];
    if (keys.length > 0) {
        scopes.push(
            inArray(
                aiBudgets.virtualApiKeyId,
                keys.map((k) => k.virtualApiKeyId)
            )
        );
    }
    if (userRoles.length > 0) {
        scopes.push(
            inArray(
                aiBudgets.roleId,
                userRoles.map((r) => r.roleId)
            )
        );
    }
    if (scopes.length === 0) {
        return { keys, keyBudgets: [], roleBudgets: [] };
    }

    const budgets = await db
        .select()
        .from(aiBudgets)
        .where(
            and(
                eq(aiBudgets.orgId, orgId),
                eq(aiBudgets.enabled, true),
                or(...scopes)
            )
        )
        .orderBy(asc(aiBudgets.budgetId));

    const keysById = new Map(keys.map((k) => [k.virtualApiKeyId, k]));
    const roleNames = new Map(userRoles.map((r) => [r.roleId, r.name]));

    const keyBudgets: AiBudgetView[] = [];
    const roleBudgets: AiBudgetView[] = [];
    for (const budget of budgets) {
        const base = await withBudgetUsage(budget, now);
        if (budget.roleId != null) {
            roleBudgets.push(
                toBudgetView(base, {
                    scope: "role",
                    roleId: budget.roleId,
                    roleName: roleNames.get(budget.roleId) ?? ""
                })
            );
        } else {
            const key = keysById.get(budget.virtualApiKeyId!)!;
            keyBudgets.push(
                toBudgetView(base, {
                    scope: "virtualApiKey",
                    virtualApiKeyId: key.virtualApiKeyId,
                    keyName: key.name,
                    personal: key.personal
                })
            );
        }
    }

    // The personal key's budgets first, then manual keys.
    keyBudgets.sort(
        (a, b) =>
            Number(b.scope === "virtualApiKey" && b.personal) -
            Number(a.scope === "virtualApiKey" && a.personal)
    );

    return { keys, keyBudgets, roleBudgets };
}
