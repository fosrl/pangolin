import { and, asc, eq, inArray, isNull, or, type SQL } from "drizzle-orm";
import { aiBudgets, db } from "@server/db";
import {
    listEffectiveAllowModels,
    listPublicResourceAiProviders,
    listSiteResourceAiProviders
} from "@server/lib/aiInferenceResource";
import {
    listUserBudgetViews,
    summarizeHeadroom,
    toBudgetView,
    withBudgetUsage,
    type AiBudgetHeadroom,
    type AiBudgetView
} from "@server/lib/aiBudgetView";

export type ResourceAiBudgetTarget =
    | { resourceId: number; siteResourceId?: undefined }
    | { siteResourceId: number; resourceId?: undefined };

export type ResourceAiBudgets = {
    // Limits on every request this user sends through the gateway (or, for
    // provider budgets with several providers attached, on part of them):
    // the user's own, then shared ones.
    budgets: AiBudgetView[];
    // Budgets on the models the gateway allows. Each applies only to
    // requests for that model, so they're shown next to the model.
    modelBudgets: AiBudgetView[];
    // The most the user can still send before a hard limit that applies to
    // every request blocks them. Model budgets, and provider budgets when
    // several providers are attached, are left out because they depend on
    // the model asked for.
    headroom: AiBudgetHeadroom[];
    // True when some hard budgets above only apply to certain providers or
    // models and so aren't counted in `headroom`.
    hasNarrowerLimits: boolean;
};

/**
 * The enabled budgets that can block a user's requests through an
 * inference gateway, matching the scopes enforcement checks
 * (aiBudgetEnforcement.fetchApplicableBudgets):
 * - their personal key's budgets, on public gateways only. Private gateways
 *   identify the user by their client, with no key.
 * - their roles' budgets;
 * - the gateway's own budgets;
 * - budgets on the enabled providers attached to it;
 * - budgets on the models it allows.
 */
export async function listResourceAiBudgets(
    orgId: string,
    userId: string,
    target: ResourceAiBudgetTarget,
    now: number = Date.now()
): Promise<ResourceAiBudgets> {
    const [attachments, models, user] = await Promise.all([
        target.resourceId !== undefined
            ? listPublicResourceAiProviders(target.resourceId)
            : listSiteResourceAiProviders(target.siteResourceId),
        listEffectiveAllowModels(target),
        listUserBudgetViews(orgId, userId, now)
    ]);

    const providers = new Map(
        attachments
            .filter((a) => a.enabled && a.providerEnabled)
            .map((a) => [a.providerId, a.name] as const)
    );
    const modelsById = new Map(models.map((m) => [m.modelId, m] as const));

    const scopes: SQL[] = [
        target.resourceId !== undefined
            ? eq(aiBudgets.resourceId, target.resourceId)
            : eq(aiBudgets.siteResourceId, target.siteResourceId)
    ];
    if (providers.size > 0) {
        scopes.push(
            and(
                inArray(aiBudgets.providerId, [...providers.keys()]),
                isNull(aiBudgets.modelId)
            )!
        );
    }
    if (modelsById.size > 0) {
        scopes.push(inArray(aiBudgets.modelId, [...modelsById.keys()]));
    }

    const rows = await db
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

    const resourceBudgets: AiBudgetView[] = [];
    const providerBudgets: AiBudgetView[] = [];
    const modelBudgets: AiBudgetView[] = [];
    for (const budget of rows) {
        const base = await withBudgetUsage(budget, now);
        if (budget.modelId != null) {
            const model = modelsById.get(budget.modelId)!;
            modelBudgets.push(
                toBudgetView(base, {
                    scope: "model",
                    modelId: model.modelId,
                    modelKey: model.modelKey,
                    providerName: model.providerName
                })
            );
        } else if (budget.providerId != null) {
            providerBudgets.push(
                toBudgetView(base, {
                    scope: "provider",
                    providerId: budget.providerId,
                    providerName: providers.get(budget.providerId) ?? ""
                })
            );
        } else {
            resourceBudgets.push(toBudgetView(base, { scope: "resource" }));
        }
    }

    const personalKeyBudgets =
        target.resourceId !== undefined
            ? user.keyBudgets.filter(
                  (b) => b.scope === "virtualApiKey" && b.personal
              )
            : [];

    // With one provider attached, every request goes to it, so its budgets
    // limit every request. With several, each limits only its own share.
    const providerBudgetsApplyToAll = providers.size === 1;

    const everyRequest = [
        ...personalKeyBudgets,
        ...user.roleBudgets,
        ...resourceBudgets,
        ...(providerBudgetsApplyToAll ? providerBudgets : [])
    ];
    const narrower = [
        ...(providerBudgetsApplyToAll ? [] : providerBudgets),
        ...modelBudgets
    ];

    return {
        budgets: [
            ...personalKeyBudgets,
            ...user.roleBudgets,
            ...resourceBudgets,
            ...providerBudgets
        ],
        modelBudgets,
        headroom: summarizeHeadroom(everyRequest),
        hasNarrowerLimits: narrower.some((b) => b.enforcement === "hard")
    };
}
