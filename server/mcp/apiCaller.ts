import type { OperationKey } from "./operations";

/**
 * How MCP tools reach Pangolin: by calling the integration API routes, so
 * every tool goes through the same permission checks, limits, audit logging
 * and follow-up work (Traefik reloads, device pushes) as an API call. Tools
 * never touch the database or the route handlers directly.
 *
 * The loopback caller below sends the request to this server's own
 * integration API with the agent's API key. A dashboard assistant can supply
 * another caller (the user's session against the dashboard API) and reuse the
 * same tools.
 */

export type ApiRequest = {
    params?: Record<string, string | number>;
    query?: Record<string, unknown>;
    body?: unknown;
};

export type ApiCaller = {
    call<T = any>(op: OperationKey, request?: ApiRequest): Promise<T>;
};

export class ApiError extends Error {
    constructor(
        readonly status: number,
        message: string,
        readonly op: OperationKey
    ) {
        super(message);
        this.name = "ApiError";
    }
}

/**
 * For adding something that may be there already: the add routes answer 409
 * then, which is no reason to stop before the rest is added.
 */
export async function ignoreConflict(call: Promise<unknown>): Promise<void> {
    try {
        await call;
    } catch (e) {
        if (!(e instanceof ApiError && e.status === 409)) throw e;
    }
}

/** `/org/{orgId}/site` + `{orgId: "acme"}` -> `/org/acme/site` */
export function fillPath(
    path: string,
    params: Record<string, string | number> = {}
): string {
    return path.replace(/\{([A-Za-z0-9_]+)\}/g, (_m, name: string) => {
        const value = params[name];
        if (value === undefined || value === null || value === "") {
            throw new Error(`Missing path parameter "${name}" for ${path}`);
        }
        return encodeURIComponent(String(value));
    });
}

export function buildQueryString(query: Record<string, unknown> = {}): string {
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) {
        if (value === undefined || value === null) continue;
        const values = Array.isArray(value) ? value : [value];
        for (const v of values) {
            if (v === undefined || v === null) continue;
            search.append(
                name,
                typeof v === "object" ? JSON.stringify(v) : String(v)
            );
        }
    }
    const s = search.toString();
    return s ? `?${s}` : "";
}

export function createLoopbackApiCaller(options: {
    /** e.g. http://127.0.0.1:3003/v1 */
    baseUrl: string;
    /** the agent's `Authorization: Bearer <api key>` header */
    authorization: string;
    /** the agent's IP, so audit logs show it rather than the loopback */
    forwardedFor?: string;
    /** sent with every call (the loopback marker for MCP OAuth tokens) */
    headers?: Record<string, string>;
    fetchImpl?: typeof fetch;
}): ApiCaller {
    const doFetch = options.fetchImpl ?? fetch;
    return {
        async call(op, request = {}) {
            const space = op.indexOf(" ");
            const method = op.slice(0, space);
            const path = op.slice(space + 1);
            const url =
                options.baseUrl +
                fillPath(path, request.params) +
                buildQueryString(request.query);

            const headers: Record<string, string> = {
                ...options.headers,
                authorization: options.authorization,
                accept: "application/json",
                "x-pangolin-source": "mcp"
            };
            if (options.forwardedFor) {
                headers["x-forwarded-for"] = options.forwardedFor;
            }
            let body: string | undefined;
            if (request.body !== undefined && method !== "GET") {
                headers["content-type"] = "application/json";
                body = JSON.stringify(request.body);
            }

            const res = await doFetch(url, { method, headers, body });
            const text = await res.text();
            let json: any;
            try {
                json = text ? JSON.parse(text) : {};
            } catch {
                if (!res.ok) {
                    throw new ApiError(res.status, text.slice(0, 500), op);
                }
                return text as any;
            }
            if (!res.ok || json?.success === false || json?.error === true) {
                throw new ApiError(
                    res.status,
                    json?.message || res.statusText || "Request failed",
                    op
                );
            }
            return (json && "data" in json ? json.data : json) as any;
        }
    };
}

/**
 * Wraps a caller so a tool can only call the operations it declared. Keeps
 * each tool's `operations` list honest: it decides whether the tool is
 * offered on this build.
 */
export function restrictApiCaller(
    api: ApiCaller,
    allowed: readonly OperationKey[],
    toolName: string
): ApiCaller {
    const set = new Set(allowed);
    return {
        async call(op, request) {
            if (!set.has(op)) {
                throw new Error(
                    `Tool ${toolName} called ${op}, which is not in its operations list`
                );
            }
            return api.call(op, request);
        }
    };
}
