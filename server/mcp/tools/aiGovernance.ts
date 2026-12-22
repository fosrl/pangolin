import { AI_GOVERNANCE_DOCS } from "@app/lib/docsLinks";
import { dashboardLink, type AnyTool, type ToolContext } from "../tool";
import { operationTool } from "./factory";

const docs = (path: string) => `https://docs.pangolin.net${path}`;

const DOCS = {
    overview: docs(AI_GOVERNANCE_DOCS.governance),
    guardrails: docs(AI_GOVERNANCE_DOCS.guardrails),
    apps: docs(AI_GOVERNANCE_DOCS.apps),
    supportedApps: docs(AI_GOVERNANCE_DOCS.supportedApps)
};

const governancePage = (ctx: ToolContext, orgId: string) =>
    dashboardLink(ctx, `/${encodeURIComponent(orgId)}/settings/ai-governance`);

const withDashboardLink = (
    data: any,
    _input: Record<string, unknown>,
    ctx: ToolContext
) =>
    data?.guardrail?.orgId
        ? { ...data, dashboard: governancePage(ctx, data.guardrail.orgId) }
        : data;

const getOverview = operationTool({
    name: "get_ai_governance_overview",
    title: "Get AI governance overview",
    description: `Show what governs AI use in an organization, one row per scope that has something set (organization, role, provider, model, public resource, private resource, virtual API key): its budgets, its guardrails (guardrailId and what is on) and, for roles, how many AI apps are blocked, guarded or routed through an AI gateway. Start here for "what AI rules do we have". Docs: ${DOCS.overview}`,
    kind: "read",
    op: "GET /org/{orgId}/ai-governance/overview",
    present: (data, input, ctx) => ({
        ...data,
        dashboard: governancePage(ctx, String(input.orgId))
    })
});

// --- AI apps on devices, per role ----------------------------------------------

const getRoleGovernance = operationTool({
    name: "get_role_ai_governance",
    title: "Get a role's AI app rules",
    description: `Get what a role does with AI apps (Claude Code, ChatGPT, Cursor...) on its members' devices: whether it is on, each governed app's state (block, guard, or gateway), whether apps need approval, and the AI gateway routed apps go through. Apps not listed aren't governed. Docs: ${DOCS.apps}`,
    kind: "read",
    op: "GET /role/{roleId}/ai-governance"
});

const updateRoleGovernance = operationTool({
    name: "update_role_ai_governance",
    title: "Set a role's AI app rules",
    description: `Choose which AI apps a role blocks, guards or routes through an AI gateway on devices connected with the Pangolin client. apps replaces the role's whole set, so call get_role_ai_governance first and send the existing apps along with the change. Nothing applies until enabled is true. Guarded and routed apps are checked with the role's guardrails: set those with create_ai_guardrail (roleId). Requests held by requireApproval show up in list_device_approvals. Fields you leave out keep their value. Docs: ${DOCS.apps} and, for what each app supports, ${DOCS.supportedApps}`,
    kind: "destructive",
    idempotent: true,
    op: "POST /role/{roleId}/ai-governance"
});

// --- guardrails --------------------------------------------------------------------

const listGuardrails = operationTool({
    name: "list_ai_guardrails",
    title: "List AI guardrails",
    description: `List an organization's AI guardrails with their full rules: secrets detection, personal data (PII) detectors and custom regex rules. Each belongs to the scope whose ID is set (provider, model, public resource, private resource, role or virtual API key), or to the whole organization when none is. Docs: ${DOCS.guardrails}`,
    kind: "read",
    op: "GET /org/{orgId}/ai-guardrails"
});

const getGuardrail = operationTool({
    name: "get_ai_guardrail",
    title: "Get AI guardrail",
    description: `Get one AI guardrail's scope and rules by guardrailId (from list_ai_guardrails or get_ai_governance_overview). Docs: ${DOCS.guardrails}`,
    kind: "read",
    op: "GET /ai-guardrail/{guardrailId}"
});

const createGuardrail = operationTool({
    name: "create_ai_guardrail",
    title: "Create AI guardrail",
    description: `Check AI requests for secrets, personal data (PII) or custom patterns, and block, redact or only log (detect) matches. Set at most one scope ID (providerId, modelId, resourceId, siteResourceId, roleId or virtualApiKeyId); none means the whole organization. The AI gateway applies every guardrail that matches a request, strictest action first; on devices, only role guardrails apply, to the apps the role guards or routes (update_role_ai_governance). A scope has one guardrail, so if it already has one, use update_ai_guardrail. Suggest detect first when the user is unsure: block and redact affect live requests. Matches are in query_ai_governance_logs. Docs: ${DOCS.guardrails}`,
    kind: "write",
    op: "PUT /org/{orgId}/ai-guardrail",
    present: withDashboardLink
});

const updateGuardrail = operationTool({
    name: "update_ai_guardrail",
    title: "Update AI guardrail",
    description: `Change an AI guardrail's rules, actions, scope or enabled state. Only the fields you pass change, but piiDetectors and regexRules each replace the whole list: call get_ai_guardrail first and send the entries to keep. Docs: ${DOCS.guardrails}`,
    kind: "destructive",
    idempotent: true,
    op: "POST /ai-guardrail/{guardrailId}",
    present: withDashboardLink
});

const deleteGuardrail = operationTool({
    name: "delete_ai_guardrail",
    title: "Delete AI guardrail",
    description:
        "Delete an AI guardrail; its scope's requests are no longer checked by it. To pause it instead, use update_ai_guardrail with enabled false.",
    kind: "destructive",
    op: "DELETE /ai-guardrail/{guardrailId}"
});

// The AI app list routes have no tools: a list does nothing until a role uses
// it, and update_role_ai_governance manages the role's lists.
export const aiGovernanceTools: AnyTool[] = [
    getOverview,
    getRoleGovernance,
    updateRoleGovernance,
    listGuardrails,
    getGuardrail,
    createGuardrail,
    updateGuardrail,
    deleteGuardrail
];
