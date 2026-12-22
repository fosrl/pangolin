import { z } from "zod";
import type { ApiCaller } from "./apiCaller";
import type { OperationCatalog, OperationKey } from "./operations";

/**
 * read: only reads. write: creates or changes things. destructive: deletes,
 * replaces or revokes, or cuts off access. Read-only connections get only
 * read tools; clients are told which tools are destructive so they can ask
 * the user first.
 */
export type ToolKind = "read" | "write" | "destructive";

export type McpKeyInfo = {
    apiKeyId: string;
    name: string;
    isRoot: boolean;
    serverAdmin?: boolean;
    /** orgs an org-scoped key belongs to (empty for root keys) */
    orgIds: string[];
    /** the integration API actions the key may perform */
    actions: string[];
    /**
     * Set when the agent signed in with OAuth: it acts as this user, in the
     * orgs in orgIds (where they're admin), with the actions their roles and
     * direct grants give them there, checked like the dashboard does.
     */
    user?: { userId: string; label: string; clientName: string | null };
};

/** whether the connection can call root-only routes (a root key or a server admin) */
export function hasServerAccess(key: McpKeyInfo): boolean {
    return key.isRoot || !!key.serverAdmin;
}

export type ToolContext = {
    api: ApiCaller;
    key: McpKeyInfo;
    readOnly: boolean;
    catalog: OperationCatalog;
    /** without a trailing slash */
    dashboardUrl: string;
    /** tools this build leaves out because it doesn't serve their routes */
    unavailableTools?: readonly string[];
};

export type ToolDefinition<S extends z.ZodObject> = {
    name: string;
    title: string;
    /** Written for the agent: what it does, when to use it, what to do first. */
    description: string;
    kind: ToolKind;
    /** Same call with the same input leaves things the same (defaults to read). */
    idempotent?: boolean;
    /**
     * Offered on read-only connections even though it can write, because the
     * tool itself refuses writes when ctx.readOnly is set.
     */
    enforcesReadOnly?: boolean;
    /**
     * Every integration API operation the tool calls. The tool is offered only
     * when all of them are served on this build (e.g. org IdPs on enterprise),
     * and it can't call anything else.
     */
    operations: readonly OperationKey[];
    /** Operations the tool uses when this build serves them, e.g. org IdPs. */
    optionalOperations?: readonly OperationKey[];
    /** The generic API tool: may call any operation in the catalog. */
    callsAnyOperation?: boolean;
    /**
     * The input schema. Built lazily from the operation catalog, so fields can
     * be taken from the routes' own schemas (catalog.field).
     */
    input: (catalog: OperationCatalog) => S;
    /**
     * `raw` is the arguments as the agent sent them, before parsing: forward
     * those to the API when passing a field straight through, since some
     * route schemas transform values (dates to epoch seconds).
     */
    run: (
        input: z.output<S>,
        ctx: ToolContext,
        raw: Record<string, unknown>
    ) => Promise<unknown>;
};

export type AnyTool = ToolDefinition<z.ZodObject>;

export function defineTool<S extends z.ZodObject>(
    def: ToolDefinition<S>
): AnyTool {
    return def as unknown as AnyTool;
}

// --- shared input fields -----------------------------------------------------

export const orgIdInput = z
    .string()
    .min(1)
    .describe(
        "Organization ID (the org's slug, as in the dashboard URL). Use list_orgs to find it."
    );

export const timeStartInput = z
    .string()
    .optional()
    .describe(
        'Start of the time range: an ISO 8601 date-time, or a relative time like "24h", "7d", "30m" meaning that long ago. Defaults to 7 days ago.'
    );

export const timeEndInput = z
    .string()
    .optional()
    .describe(
        'End of the time range: ISO 8601 date-time or relative ("1h" = one hour ago). Defaults to now.'
    );

export const limitInput = (max: number, def: number) =>
    z
        .number()
        .int()
        .min(1)
        .max(max)
        .optional()
        .describe(`How many rows to return (default ${def}, max ${max}).`);

// --- helpers -------------------------------------------------------------------

/**
 * Turns "24h", "7d", "15m", "2w" (meaning that long ago) or an ISO date into
 * an ISO string. Returns undefined for undefined.
 */
export function resolveTime(
    value: string | undefined,
    now: Date = new Date()
): string | undefined {
    if (value === undefined || value === "") return undefined;
    const trimmed = value.trim().toLowerCase();
    if (trimmed === "now") return now.toISOString();
    const rel = /^(\d+(?:\.\d+)?)\s*(s|m|h|d|w)$/.exec(trimmed);
    if (rel) {
        const unitMs = {
            s: 1_000,
            m: 60_000,
            h: 3_600_000,
            d: 86_400_000,
            w: 604_800_000
        }[rel[2] as "s" | "m" | "h" | "d" | "w"];
        return new Date(now.getTime() - Number(rel[1]) * unitMs).toISOString();
    }
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) {
        throw new Error(
            `Invalid time "${value}": use an ISO 8601 date-time or a relative time like "24h" or "7d"`
        );
    }
    return new Date(parsed).toISOString();
}

/** A link into the dashboard for the user to open. */
export function dashboardLink(ctx: ToolContext, path: string): string {
    return `${ctx.dashboardUrl}${path.startsWith("/") ? "" : "/"}${path}`;
}

/** drops undefined values, so optional inputs aren't sent as explicit fields */
export function compact<T extends Record<string, unknown>>(obj: T): Partial<T> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
        if (v !== undefined) out[k] = v;
    }
    return out as Partial<T>;
}

/** picks keys from an input object, dropping undefined ones */
export function pick<T extends Record<string, unknown>, K extends keyof T>(
    obj: T,
    keys: readonly K[]
): Partial<Pick<T, K>> {
    const out: Partial<Pick<T, K>> = {};
    for (const k of keys) {
        if (obj[k] !== undefined) out[k] = obj[k];
    }
    return out;
}
