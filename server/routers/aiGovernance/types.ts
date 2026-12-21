import type {
    AiGuardrailAction,
    AiPiiDetector,
    AiRegexRule
} from "@app/lib/aiAppCatalog";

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
    secretsEnabled: boolean;
    piiDetectorCount: number;
    regexRuleCount: number;
    routing: AiAppListRouting;
    gatewaySiteResourceId: number | null;
    gatewayName: string | null;
    roleCount: number;
    updatedAt: number;
};

export type AiAppListDetail = Omit<
    AiAppListSummary,
    "piiDetectorCount" | "regexRuleCount"
> & {
    secretsAction: AiGuardrailAction;
    piiDetectors: AiPiiDetector[];
    regexRules: AiRegexRule[];
};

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
    listIds: number[];
};

export type GetRoleAiGovernanceResponse = RoleAiGovernanceValues;
export type UpdateRoleAiGovernanceResponse = RoleAiGovernanceValues;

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
    userDisplayName: string | null;
};

export type QueryAiGovernanceLogsResponse = {
    log: AiGovernanceLogRow[];
    pagination: { total: number; limit: number; offset: number };
};
