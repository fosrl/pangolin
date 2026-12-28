import { z } from "zod";
import { AI_GOVERNANCE_DOCS } from "@app/lib/docsLinks";
import { objectShape, type OperationKey } from "../operations";
import {
    defineTool,
    limitInput,
    resolveTime,
    timeEndInput,
    timeStartInput,
    type AnyTool
} from "../tool";

const DOCS = {
    request: "https://docs.pangolin.net/manage/analytics/request",
    access: "https://docs.pangolin.net/manage/analytics/access",
    action: "https://docs.pangolin.net/manage/analytics/action",
    connection: "https://docs.pangolin.net/manage/analytics/connection",
    ssh: "https://docs.pangolin.net/manage/analytics/ssh",
    dns: "https://docs.pangolin.net/manage/analytics/dns",
    aiSessions: "https://docs.pangolin.net/manage/ai/session-logs",
    aiUsage: "https://docs.pangolin.net/manage/ai/usage-analytics",
    aiGovernance: `https://docs.pangolin.net${AI_GOVERNANCE_DOCS.logs}`
};

/** query fields the log tools handle themselves */
const MANAGED = new Set(["timeStart", "timeEnd", "limit", "offset"]);

/**
 * A log or analytics query: the route's own filters, plus relative time
 * ranges ("24h") and a row cap that keeps results small enough for an agent.
 */
function logTool(opts: {
    name: string;
    title: string;
    description: string;
    op: OperationKey;
    /** rows to return by default (list endpoints only) */
    defaultLimit?: number;
    maxLimit?: number;
}): AnyTool {
    const paged = opts.defaultLimit !== undefined;
    let filters: string[] = [];
    return defineTool<z.ZodObject>({
        name: opts.name,
        title: opts.title,
        description: opts.description,
        kind: "read",
        operations: [opts.op],
        input: (c) => {
            const op = c.get(opts.op);
            const shape: Record<string, z.ZodType> = {};
            for (const [name, schema] of Object.entries(
                objectShape(op.params) ?? {}
            )) {
                shape[name] = schema;
            }
            const query = objectShape(op.query) ?? {};
            filters = [];
            for (const [name, schema] of Object.entries(query)) {
                if (MANAGED.has(name) || name in shape) continue;
                shape[name] = schema.optional();
                filters.push(name);
            }
            if ("timeStart" in query) shape.timeStart = timeStartInput;
            if ("timeEnd" in query) shape.timeEnd = timeEndInput;
            if (paged && "limit" in query) {
                shape.limit = limitInput(
                    opts.maxLimit ?? 1000,
                    opts.defaultLimit!
                );
            }
            if (paged && "offset" in query) {
                shape.offset = z
                    .number()
                    .int()
                    .min(0)
                    .optional()
                    .describe("Rows to skip, for the next page.");
            }
            return z.object(shape);
        },
        run: async (parsed, ctx, raw) => {
            const input = parsed as any;
            const params: Record<string, string | number> = {};
            const query: Record<string, unknown> = {};
            const op = ctx.catalog.get(opts.op);
            for (const name of Object.keys(objectShape(op.params) ?? {})) {
                if (raw[name] !== undefined) {
                    params[name] = raw[name] as string | number;
                }
            }
            for (const name of filters) {
                if (raw[name] !== undefined) query[name] = raw[name];
            }
            query.timeStart = resolveTime(input.timeStart);
            query.timeEnd = resolveTime(input.timeEnd);
            const limit = paged
                ? (input.limit ?? opts.defaultLimit)
                : undefined;
            if (paged) {
                query.limit = limit;
                query.offset = input.offset;
            }
            const data = await ctx.api.call(opts.op, { params, query });
            return paged ? withPaging(data, limit!, input.offset ?? 0) : data;
        }
    });
}

/** tells the agent whether there is more, and how to get it */
function withPaging(data: any, limit: number, offset: number) {
    if (!data || typeof data !== "object") return data;
    const rows = Object.values(data).find(Array.isArray) as
        unknown[] | undefined;
    const total = data.pagination?.total;
    const returned = rows?.length ?? 0;
    const more =
        typeof total === "number"
            ? offset + returned < total
            : returned >= limit;
    return {
        ...data,
        paging: {
            returned,
            offset,
            total,
            more,
            next: more ? { offset: offset + returned, limit } : undefined
        }
    };
}

const TIME_NOTE =
    'Times accept ISO dates or relative values ("1h", "24h", "7d"); the default range is the last 7 days.';

export const logTools: AnyTool[] = [
    logTool({
        name: "query_request_logs",
        title: "Query HTTP request logs",
        description: `Search the HTTP request logs of public resources: each request with its time, resource, host, path, method, user, IP, country, whether it was allowed or blocked and why (reason). Filter by resource, user (actorId or actor), IP, country (location), host, path, method or action (true = allowed, false = denied). Rows carry the current actorDisplayName next to actor (the username or API key name saved at the time); to filter by person, prefer actorId, with IDs from filterAttributes.actorOptions. ${TIME_NOTE} For totals and trends, use get_request_analytics. Docs: ${DOCS.request}`,
        op: "GET /org/{orgId}/logs/request",
        defaultLimit: 100
    }),
    logTool({
        name: "get_request_analytics",
        title: "Get request analytics",
        description: `Totals and breakdowns of HTTP requests to public resources over a time range: requests over time, allowed vs blocked, top countries, and more, for the whole organization or one resource. ${TIME_NOTE} Docs: ${DOCS.request}`,
        op: "GET /org/{orgId}/logs/analytics"
    }),
    logTool({
        name: "query_access_logs",
        title: "Query authentication logs",
        description: `Search authentication attempts on resources: who tried to get in, how (SSO, password, PIN, email code, share link...), from where, and whether it succeeded. Good for "who accessed X" and failed-login investigations. Rows carry the current actorDisplayName next to actor (the username or API key name saved at the time); to filter by person, prefer actorId, with IDs from filterAttributes.actorOptions. ${TIME_NOTE} Enterprise/Cloud. Docs: ${DOCS.access}`,
        op: "GET /org/{orgId}/logs/access",
        defaultLimit: 100
    }),
    logTool({
        name: "query_action_logs",
        title: "Query admin action logs",
        description: `Search the admin audit trail: every change made in the organization (create/update/delete of sites, resources, users, roles...) with who made it (user or API key) and when. Filter by action name, actorId or actor. Rows carry the current actorDisplayName next to actor (the username or API key name saved at the time); to filter by person, prefer actorId, with IDs from filterAttributes.actorOptions. ${TIME_NOTE} Enterprise/Cloud. Docs: ${DOCS.action}`,
        op: "GET /org/{orgId}/logs/action",
        defaultLimit: 100
    }),
    logTool({
        name: "query_connection_logs",
        title: "Query network connection logs",
        description: `Search TCP/UDP sessions between clients and private resources: source and destination addresses, protocol, client, user, site, resource and bytes. ${TIME_NOTE} Enterprise/Cloud. Docs: ${DOCS.connection}`,
        op: "GET /org/{orgId}/logs/connection",
        defaultLimit: 100
    }),
    logTool({
        name: "query_ssh_sessions",
        title: "Query SSH session logs",
        description: `Search SSH sessions to resources (through the client or the browser): who connected to which host as which user, and when. Use list_ssh_session_commands for what was run. ${TIME_NOTE} Enterprise/Cloud. Docs: ${DOCS.ssh}`,
        op: "GET /org/{orgId}/logs/ssh",
        defaultLimit: 100
    }),
    logTool({
        name: "list_ssh_session_commands",
        title: "List SSH session commands",
        description: `List the commands run in one SSH session. Docs: ${DOCS.ssh}`,
        op: "GET /org/{orgId}/logs/ssh/{sshSessionLogId}/commands",
        defaultLimit: 200
    }),
    logTool({
        name: "query_dns_logs",
        title: "Query DNS query logs",
        description: `Search the domains looked up on client devices, allowed and blocked, with the DNS list that matched, counted per interval. Filter by user, client, list, domain or action. ${TIME_NOTE} Enterprise/Cloud. Docs: ${DOCS.dns}`,
        op: "GET /org/{orgId}/logs/dns",
        defaultLimit: 100
    }),
    logTool({
        name: "get_dns_analytics",
        title: "Get DNS analytics",
        description: `Totals and top domains for DNS queries on client devices, allowed and blocked. ${TIME_NOTE} Docs: ${DOCS.dns}`,
        op: "GET /org/{orgId}/logs/dns/analytics"
    }),
    logTool({
        name: "query_ai_session_logs",
        title: "Query AI gateway session logs",
        description: `Search AI gateway requests: provider, model, API format (capability), user or virtual API key, tokens, cost and latency. ${TIME_NOTE} Docs: ${DOCS.aiSessions}`,
        op: "GET /org/{orgId}/logs/ai",
        defaultLimit: 50,
        maxLimit: 500
    }),
    logTool({
        name: "query_ai_governance_logs",
        title: "Query AI governance logs",
        description: `Search what AI governance did: requests from governed AI apps on devices, and AI gateway requests that matched a guardrail, each with the action taken (allowed, blocked, redacted, detected, pending approval, or upstream: sent to the AI gateway), the rules that matched and who made it. The matched text is never included. Filter by app, action, user, client, actor or AI gateway resource; values for actor and resource are in filterAttributes. ${TIME_NOTE} Enterprise/Cloud. Docs: ${DOCS.aiGovernance}`,
        op: "GET /org/{orgId}/logs/ai-governance",
        defaultLimit: 50
    }),
    defineTool({
        name: "get_ai_usage",
        title: "Get AI usage analytics",
        description: `AI gateway cost, token and request totals over a time range, broken down by: overview (totals and trend), providers, resources, users-roles, virtual-api-keys, or filters (the providers, models, users... seen in the range). Filter by provider, model, resource, role, user or key. ${TIME_NOTE} Docs: ${DOCS.aiUsage}`,
        kind: "read",
        operations: [
            "GET /org/{orgId}/logs/ai/usage/overview",
            "GET /org/{orgId}/logs/ai/usage/providers",
            "GET /org/{orgId}/logs/ai/usage/resources",
            "GET /org/{orgId}/logs/ai/usage/users-roles",
            "GET /org/{orgId}/logs/ai/usage/virtual-api-keys",
            "GET /org/{orgId}/logs/ai/usage/filters"
        ],
        input: (c) =>
            z.object({
                orgId: z.string(),
                breakdown: z
                    .enum([
                        "overview",
                        "providers",
                        "resources",
                        "users-roles",
                        "virtual-api-keys",
                        "filters"
                    ])
                    .optional()
                    .describe("Default overview."),
                timeStart: timeStartInput,
                timeEnd: timeEndInput,
                ...Object.fromEntries(
                    [
                        "providerId",
                        "model",
                        "resourceId",
                        "roleId",
                        "userId",
                        "virtualApiKeyId"
                    ].map((f) => [
                        f,
                        c
                            .field(
                                "GET /org/{orgId}/logs/ai/usage/overview",
                                f,
                                "query"
                            )
                            .optional()
                    ])
                )
            }),
        run: async (input: any, ctx, raw) => {
            const breakdown = input.breakdown ?? "overview";
            const op =
                `GET /org/{orgId}/logs/ai/usage/${breakdown}` as OperationKey;
            const query: Record<string, unknown> = {
                timeStart: resolveTime(input.timeStart),
                timeEnd: resolveTime(input.timeEnd)
            };
            if (breakdown !== "filters") {
                for (const f of [
                    "providerId",
                    "model",
                    "resourceId",
                    "roleId",
                    "userId",
                    "virtualApiKeyId"
                ]) {
                    if (raw[f] !== undefined) query[f] = raw[f];
                }
            }
            return ctx.api.call(op, {
                params: { orgId: input.orgId },
                query
            });
        }
    })
];
