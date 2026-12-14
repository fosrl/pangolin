import logger from "@server/logger";
import { processAlerts } from "#dynamic/lib/alerts";
import {
    AiBudget,
    aiModels,
    aiProviders,
    db,
    resources,
    roles,
    siteResources,
    virtualApiKeys
} from "@server/db";
import { eq } from "drizzle-orm";

/**
 * What the budget applies to, as readable fields for the alert email and
 * webhook payload.
 */
async function describeBudgetScope(
    budget: AiBudget
): Promise<Record<string, unknown>> {
    if (budget.providerId != null) {
        const [row] = await db
            .select({ name: aiProviders.name })
            .from(aiProviders)
            .where(eq(aiProviders.providerId, budget.providerId))
            .limit(1);
        return { budgetScope: "AI provider", providerName: row?.name };
    }
    if (budget.modelId != null) {
        const [row] = await db
            .select({ name: aiModels.name, modelKey: aiModels.modelKey })
            .from(aiModels)
            .where(eq(aiModels.modelId, budget.modelId))
            .limit(1);
        return {
            budgetScope: "AI model",
            modelName: row?.name,
            modelKey: row?.modelKey
        };
    }
    if (budget.resourceId != null) {
        const [row] = await db
            .select({ name: resources.name })
            .from(resources)
            .where(eq(resources.resourceId, budget.resourceId))
            .limit(1);
        return { budgetScope: "Public resource", resourceName: row?.name };
    }
    if (budget.siteResourceId != null) {
        const [row] = await db
            .select({ name: siteResources.name })
            .from(siteResources)
            .where(eq(siteResources.siteResourceId, budget.siteResourceId))
            .limit(1);
        return { budgetScope: "Private resource", resourceName: row?.name };
    }
    if (budget.roleId != null) {
        const [row] = await db
            .select({ name: roles.name })
            .from(roles)
            .where(eq(roles.roleId, budget.roleId))
            .limit(1);
        return { budgetScope: "Role", roleName: row?.name };
    }
    if (budget.virtualApiKeyId != null) {
        const [row] = await db
            .select({ name: virtualApiKeys.name })
            .from(virtualApiKeys)
            .where(eq(virtualApiKeys.virtualApiKeyId, budget.virtualApiKeyId))
            .limit(1);
        return { budgetScope: "API key", apiKeyName: row?.name };
    }
    return { budgetScope: "Organization" };
}

/**
 * Fire an `ai_budget_exceeded` alert. Called once per budget per budget
 * period, when usage first reaches the budget's amount.
 */
export async function fireAiBudgetExceededAlert(
    budget: AiBudget,
    usageAmount: number
): Promise<void> {
    try {
        const scope = await describeBudgetScope(budget);
        await processAlerts({
            eventType: "ai_budget_exceeded",
            orgId: budget.orgId,
            aiBudgetId: budget.budgetId,
            data: {
                status: "exceeded",
                budgetId: budget.budgetId,
                ...scope,
                amount: budget.amount,
                unit: budget.unit,
                period: budget.period,
                usageAmount,
                enforcement: budget.enforcement
            }
        });
    } catch (err) {
        logger.error(
            `fireAiBudgetExceededAlert: unexpected error for budgetId ${budget.budgetId}`,
            err
        );
    }
}
