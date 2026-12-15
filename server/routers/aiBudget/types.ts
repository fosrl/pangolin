import type { AiBudget } from "@server/db";
import type { PaginatedResponse } from "@server/types/Pagination";
import type {
    AiBudgetHeadroom,
    AiBudgetUsageBase,
    AiBudgetView
} from "@server/lib/aiBudgetView";
import type { MyAiBudgets } from "@server/lib/myAiBudgets";

export type { AiBudgetHeadroom, AiBudgetUsageBase, AiBudgetView };

export type ListAiBudgetsResponse = PaginatedResponse<{
    budgets: AiBudget[];
}>;

export type ListAiBudgetsByScopeResponse = {
    budgets: AiBudget[];
};

export type GetAiBudgetResponse = {
    budget: AiBudget;
};

export type CreateOrEditAiBudgetResponse = {
    budget: AiBudget;
};

export type ListMyAiBudgetsResponse = MyAiBudgets;
