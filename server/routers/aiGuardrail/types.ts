import type { PaginatedResponse } from "@server/types/Pagination";
import type { AiGuardrailView } from "@server/lib/aiGovernance/guardrails";

export type { AiGuardrailView };

export type ListAiGuardrailsResponse = PaginatedResponse<{
    guardrails: AiGuardrailView[];
}>;

/** Holds at most one guardrail: there is one per scope. */
export type ListAiGuardrailsByScopeResponse = {
    guardrails: AiGuardrailView[];
};

export type GetAiGuardrailResponse = {
    guardrail: AiGuardrailView;
};

export type CreateOrEditAiGuardrailResponse = {
    guardrail: AiGuardrailView;
};
