import {
    listUserBudgetViews,
    summarizeHeadroom,
    type AiBudgetHeadroom,
    type AiBudgetView
} from "@server/lib/aiBudgetView";

export type MyAiBudgets = {
    // Budgets on the user's own keys, then budgets on their roles.
    budgets: AiBudgetView[];
    // For each of the user's keys, how much more it can use before a hard
    // limit blocks it: the key's own budgets plus the user's role budgets,
    // since the gateway checks the key user's roles on every key request.
    keys: { virtualApiKeyId: string; headroom: AiBudgetHeadroom[] }[];
};

/**
 * The enabled budgets that apply to a user wherever they send requests:
 * budgets on their own virtual API keys (identity key and manual keys
 * attributed to them) and budgets on roles they hold. Gateway, provider
 * and model budgets depend on where a request goes, so they're listed per
 * gateway instead (see resourceAiBudgets).
 */
export async function listMyAiBudgets(
    orgId: string,
    userId: string,
    now: number = Date.now()
): Promise<MyAiBudgets> {
    const { keys, keyBudgets, roleBudgets } = await listUserBudgetViews(
        orgId,
        userId,
        now
    );

    return {
        budgets: [...keyBudgets, ...roleBudgets],
        keys: keys.map((key) => ({
            virtualApiKeyId: key.virtualApiKeyId,
            headroom: summarizeHeadroom([
                ...keyBudgets.filter(
                    (b) =>
                        b.scope === "virtualApiKey" &&
                        b.virtualApiKeyId === key.virtualApiKeyId
                ),
                ...roleBudgets
            ])
        }))
    };
}
