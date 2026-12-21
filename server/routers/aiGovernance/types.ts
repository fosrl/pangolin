import type { RoleAiAppState } from "@server/lib/aiGovernance/roleApps";
import type { AiBudget } from "@server/db";

export type { RoleAiAppState };

export type AiAppListMode = "block" | "regulate";
export const AI_APP_LIST_MODES = ["block", "regulate"] as const;

export type AiAppListRouting = "device" | "gateway";
export const AI_APP_LIST_ROUTINGS = ["device", "gateway"] as const;

export type AiAppListSummary = {
    aiAppListId: number;
    name: string;
    description: string | null;
    mode: AiAppListMode;
    apps: string[];
    routing: AiAppListRouting;
    gatewaySiteResourceId: number | null;
    gatewayName: string | null;
    roleCount: number;
    updatedAt: number;
};

export type AiAppListDetail = AiAppListSummary;

export type ListAiAppListsResponse = {
    lists: AiAppListSummary[];
    /** Whether any role has AI governance on with approvals required. */
    approvalsRequired: boolean;
};
export type GetAiAppListResponse = AiAppListDetail;
export type CreateAiAppListResponse = AiAppListDetail;
export type UpdateAiAppListResponse = AiAppListDetail;

export type RoleAiGovernanceValues = {
    enabled: boolean;
    requireApproval: boolean;
    /** App id to what the role does with it. Apps left out are not governed. */
    apps: Record<string, RoleAiAppState>;
    /** The AI gateway (inference private resource) routed apps go through. */
    gatewaySiteResourceId: number | null;
};

export type GetRoleAiGovernanceResponse = RoleAiGovernanceValues;
export type UpdateRoleAiGovernanceResponse = RoleAiGovernanceValues;

export type AiGovernanceScopeType =
    | "org"
    | "role"
    | "provider"
    | "model"
    | "resource"
    | "siteResource"
    | "virtualApiKey";

/** What is configured on one scope, for the AI governance overview. */
export type AiGovernanceOverviewRow = {
    scopeType: AiGovernanceScopeType;
    /** Null for the organization itself. */
    scopeId: number | string | null;
    name: string;
    /** niceId of a resource or provider (the provider's, for a model). */
    niceId: string | null;
    /** The provider a model belongs to. */
    providerName: string | null;
    budgets: Pick<
        AiBudget,
        "budgetId" | "amount" | "unit" | "period" | "enforcement" | "enabled"
    >[];
    guardrails: {
        guardrailId: number;
        enabled: boolean;
        secretsEnabled: boolean;
        piiDetectorCount: number;
        regexRuleCount: number;
    } | null;
    /** Roles only: AI app governance. */
    apps: {
        enabled: boolean;
        requireApproval: boolean;
        blocked: number;
        guarded: number;
        routed: number;
    } | null;
};

export type GetAiGovernanceOverviewResponse = {
    rows: AiGovernanceOverviewRow[];
};

export type AiGovernanceLogAction =
    "allowed" | "blocked" | "redacted" | "detected" | "pending" | "upstream";

export const AI_GOVERNANCE_LOG_ACTIONS: readonly AiGovernanceLogAction[] = [
    "allowed",
    "blocked",
    "redacted",
    "detected",
    "pending",
    "upstream"
];

export type AiGovernanceLogRow = {
    id: number;
    timestamp: number;
    appId: string;
    action: AiGovernanceLogAction;
    rules: string[];
    host: string | null;
    count: number;
    clientId: number | null;
    clientName: string | null;
    userId: string | null;
    userEmail: string | null;
    userName: string | null;
};

export type QueryAiGovernanceLogsResponse = {
    log: AiGovernanceLogRow[];
    pagination: { total: number; limit: number; offset: number };
};
