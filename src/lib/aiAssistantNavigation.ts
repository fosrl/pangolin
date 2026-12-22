/**
 * The AI assistant's `open_dashboard_page` tool: the model asks to open a
 * dashboard page and the panel opens it in the browser (the tool has no
 * server side). Shared by the chat route (tool schema, prompt) and the panel
 * (the check before navigating).
 */

export const OPEN_PAGE_TOOL = "open_dashboard_page";

/** what the panel reports back to the model, and keeps for "Go back" */
export type OpenPageOutput = { opened: string; from: string };

/**
 * Main pages, for the prompt. Detail pages (a site, a resource) come from
 * the links the dashboard tools return. A test checks each one exists in
 * src/app, so this list can't point at a page that's gone.
 */
export const DASHBOARD_PAGES: readonly { path: string; what: string }[] = [
    { path: "/{orgId}/settings/sites", what: "sites" },
    { path: "/{orgId}/settings/resources/public", what: "public resources" },
    { path: "/{orgId}/settings/resources/private", what: "private resources" },
    { path: "/{orgId}/settings/clients/user", what: "user devices" },
    { path: "/{orgId}/settings/clients/machine", what: "machine clients" },
    { path: "/{orgId}/settings/access", what: "users, roles and invitations" },
    { path: "/{orgId}/settings/ai-providers", what: "AI providers" },
    {
        path: "/{orgId}/settings/ai-governance",
        what: "AI governance (budgets, guardrails and AI app rules)"
    },
    { path: "/{orgId}/settings/domains", what: "domains" },
    { path: "/{orgId}/settings/health-checks", what: "health checks" },
    { path: "/{orgId}/settings/alerting", what: "alert rules" },
    { path: "/{orgId}/settings/share-links", what: "share links" },
    { path: "/{orgId}/settings/api-keys", what: "API keys" },
    { path: "/{orgId}/settings/blueprints", what: "blueprints" },
    { path: "/{orgId}/settings/logs/request", what: "request logs" },
    { path: "/{orgId}/settings/logs/access", what: "access logs" },
    { path: "/{orgId}/settings/logs/action", what: "action (audit) logs" },
    {
        path: "/{orgId}/settings/logs/ai-governance",
        what: "AI governance logs"
    },
    { path: "/{orgId}/settings/general", what: "organization settings" },
    { path: "/admin", what: "server admin (server admins only)" }
];

const MAX_PATH = 500;
// a path on this dashboard, optionally with a query: no scheme, no host,
// no "//", no "..", no fragment
const PATH_PATTERN = /^\/(?!\/)[A-Za-z0-9._~\-/%]*(\?[A-Za-z0-9._~\-=&%+,]*)?$/;

/**
 * The path as the browser would open it (dot segments and their encoded
 * forms resolved), or null if it isn't a path on this dashboard.
 */
export function normalizeDashboardPath(path: string): string | null {
    if (path.length > MAX_PATH || !PATH_PATTERN.test(path)) return null;
    let url: URL;
    try {
        url = new URL(path, "http://dashboard.invalid");
    } catch {
        return null;
    }
    if (url.host !== "dashboard.invalid") return null;
    return url.pathname + url.search;
}

/** a well-formed path on this dashboard (not where it may lead) */
export function isDashboardPath(path: string): boolean {
    const normalized = normalizeDashboardPath(path);
    return normalized !== null && normalized === path;
}

/**
 * Whether the assistant may open this path for this user: pages of the orgs
 * they administer, or the server admin pages for server admins. Checks the
 * path as the browser would resolve it.
 */
export function canOpenDashboardPath(
    path: string,
    user: { adminOrgIds: readonly string[]; serverAdmin: boolean }
): boolean {
    if (!isDashboardPath(path)) return false;
    let first: string;
    try {
        first = decodeURIComponent(path.split("?")[0].split("/")[1] ?? "");
    } catch {
        return false;
    }
    if (first === "admin") return user.serverAdmin;
    return user.adminOrgIds.includes(first);
}

/**
 * Verbs of tools that only read. Every MCP tool is named <verb>_<thing>, and
 * a test (server/mcp/tools.test.ts) checks that exactly the read tools use
 * these verbs, so the panel can tell changes apart by name.
 */
const READ_VERBS = new Set([
    "describe",
    "export",
    "get",
    "list",
    "lookup",
    "query",
    "search",
    "test"
]);

export function isReadToolName(name: string): boolean {
    return READ_VERBS.has(name.split("_")[0]);
}

/**
 * The dashboard page a tool result links to (its top-level `dashboard`
 * link, or one a level down), as a path. MCP results arrive as
 * `{ content: [{ type: "text", text: "<json>" }] }`.
 */
export function dashboardPathOf(output: unknown): string | null {
    const content = (output as { content?: unknown })?.content;
    if (!Array.isArray(content)) return null;
    for (const item of content) {
        if (item?.type !== "text" || typeof item.text !== "string") continue;
        let data: unknown;
        try {
            data = JSON.parse(item.text);
        } catch {
            continue;
        }
        const link = findDashboardLink(data);
        if (!link) continue;
        try {
            const url = new URL(link, "http://dashboard.invalid");
            return url.pathname + url.search;
        } catch {
            continue;
        }
    }
    return null;
}

function findDashboardLink(data: unknown): string | null {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const obj = data as Record<string, unknown>;
    if (typeof obj.dashboard === "string") return obj.dashboard;
    for (const value of Object.values(obj)) {
        if (value && typeof value === "object" && !Array.isArray(value)) {
            const inner = (value as Record<string, unknown>).dashboard;
            if (typeof inner === "string") return inner;
        }
    }
    return null;
}

/**
 * The path of a link that points at this dashboard (a relative path, or a URL
 * on the dashboard's own origin), so it can open in the same tab; null for
 * anything else (docs, other sites, other schemes).
 */
export function inDashboardPath(
    href: string,
    origins: string | readonly string[]
): string | null {
    const allowed = (typeof origins === "string" ? [origins] : origins)
        .map(originOf)
        .filter(Boolean);
    if (href.startsWith("/") && !href.startsWith("//")) {
        return isDashboardPath(href) ? href : null;
    }
    let url: URL;
    try {
        url = new URL(href);
    } catch {
        return null;
    }
    if (!allowed.includes(url.origin)) return null;
    const path = url.pathname + url.search;
    return isDashboardPath(path) ? path : null;
}

function originOf(url: string): string {
    try {
        return new URL(url).origin;
    } catch {
        return "";
    }
}
