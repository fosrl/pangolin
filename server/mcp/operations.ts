import type { Router } from "express";
import { z } from "zod";
import { registry } from "@server/openApi";

/**
 * The integration API operations the MCP server can call, read from the
 * OpenAPI registry (the request schemas the routes validate with) and kept
 * only when the integration router really serves them on this build. Tools
 * take their input fields from here, so a field added to an API route reaches
 * the tool without being typed out twice.
 */

export type HttpMethod = "GET" | "PUT" | "POST" | "DELETE" | "PATCH";

/** e.g. `PUT /org/{orgId}/site`, the method and the OpenAPI path */
export type OperationKey = `${HttpMethod} /${string}`;

export type Operation = {
    key: OperationKey;
    method: HttpMethod;
    /** OpenAPI path, with `{param}` placeholders */
    path: string;
    description: string;
    tags: string[];
    /** legacy aliases and routes marked deprecated */
    deprecated: boolean;
    params?: z.ZodType;
    query?: z.ZodType;
    body?: z.ZodType;
};

const METHODS = new Set<HttpMethod>(["GET", "PUT", "POST", "DELETE", "PATCH"]);

export function operationKey(method: string, path: string): OperationKey {
    return `${method.toUpperCase() as HttpMethod} ${path}` as OperationKey;
}

/** `/org/:orgId/site` -> `/org/{orgId}/site` */
export function expressPathToOpenApi(path: string): string {
    return path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

/**
 * `PUT /org/{orgId}/site` -> `PUT /org/{}/site`. OpenAPI paths and Express
 * routes sometimes name the same parameter differently; only the position
 * matters for the URL.
 */
export function routeShape(key: OperationKey): string {
    return key.replace(/\{[^}]+\}/g, "{}");
}

/** The method + path of every route mounted on an Express router. */
export function mountedOperationKeys(router: Router): Set<OperationKey> {
    const keys = new Set<OperationKey>();
    for (const layer of (router as any).stack ?? []) {
        const route = layer?.route;
        if (!route) continue;
        const paths: unknown[] = Array.isArray(route.path)
            ? route.path
            : [route.path];
        for (const p of paths) {
            if (typeof p !== "string") continue;
            for (const [method, on] of Object.entries(route.methods ?? {})) {
                if (!on || method === "_all") continue;
                keys.add(operationKey(method, expressPathToOpenApi(p)));
            }
        }
    }
    return keys;
}

/**
 * Whether one of the routers serves an operation. The integration API's
 * OpenAPI document and the MCP catalog both use it, so they list the same
 * operations: some are registered in OpenAPI but only mounted on the
 * dashboard API.
 */
export function servedOperations(
    ...routers: Router[]
): (key: OperationKey) => boolean {
    const shapes = new Set(
        routers.flatMap((r) => [...mountedOperationKeys(r)].map(routeShape))
    );
    return (key) => shapes.has(routeShape(key));
}

export class OperationCatalog {
    /** several registry entries can share a key (e.g. a YAML and a JSON body) */
    private readonly byKey = new Map<OperationKey, Operation[]>();

    constructor(operations: Operation[]) {
        for (const op of operations) {
            const list = this.byKey.get(op.key) ?? [];
            list.push(op);
            this.byKey.set(op.key, list);
        }
    }

    has(key: OperationKey): boolean {
        return this.byKey.has(key);
    }

    /** every registry entry for the key */
    variants(key: OperationKey): Operation[] {
        return this.byKey.get(key) ?? [];
    }

    get(key: OperationKey): Operation {
        const op = this.byKey.get(key)?.[0];
        if (!op) {
            throw new Error(`Unknown integration API operation: ${key}`);
        }
        return op;
    }

    all(): Operation[] {
        return [...this.byKey.values()].map((list) => list[0]);
    }

    /**
     * The zod schema of one body (or query) field of an operation, so a tool
     * input reuses the route's own validation. Throws when the field is
     * missing: a tool was written against a field the route no longer has.
     */
    field(key: OperationKey, name: string, from: "body" | "query" = "body") {
        for (const op of this.variants(key)) {
            for (const shape of objectShapes(op[from])) {
                if (name in shape) return shape[name] as z.ZodType;
            }
        }
        throw new Error(`${key} has no ${from} field "${name}"`);
    }

    /** a set of fields, see field() */
    fields<K extends string>(
        key: OperationKey,
        names: readonly K[],
        from: "body" | "query" = "body"
    ): Record<K, z.ZodType> {
        const out = {} as Record<K, z.ZodType>;
        for (const name of names) {
            out[name] = this.field(key, name, from);
        }
        return out;
    }
}

/** the shapes of an object schema, or of each object in a union */
export function objectShapes(
    schema: z.ZodType | undefined
): Record<string, z.ZodType>[] {
    const shape = objectShape(schema);
    if (shape) return [shape];
    let s: any = schema;
    for (let i = 0; i < 10 && s; i++) {
        const def = s._zod?.def;
        if (!def) break;
        if (Array.isArray(def.options)) {
            return def.options.flatMap((o: z.ZodType) => objectShapes(o));
        }
        s = def.in ?? def.innerType ?? def.schema ?? undefined;
    }
    return [];
}

/** the shape of a zod object, looking through pipes, defaults and the like */
export function objectShape(
    schema: z.ZodType | undefined
): Record<string, z.ZodType> | undefined {
    let s: any = schema;
    for (let i = 0; i < 10 && s; i++) {
        if (s.shape && typeof s.shape === "object") return s.shape;
        const def = s._zod?.def;
        if (!def) return undefined;
        if (def.type === "intersection") {
            // both sides apply: offer the fields of both
            const left = objectShape(def.left);
            const right = objectShape(def.right);
            if (!left && !right) return undefined;
            return { ...(right ?? {}), ...(left ?? {}) };
        }
        s = def.in ?? def.innerType ?? def.schema ?? undefined;
    }
    return undefined;
}

/**
 * Integration API operations MCP never offers, even where the API serves
 * them: their routes also refuse MCP clients (verifyApiKeyNotMcp).
 */
export const NOT_FOR_MCP: ReadonlySet<OperationKey> = new Set([
    // a dashboard session for any user (flags.enable_api_create_user_sessions)
    operationKey("POST", "/user/{userId}/session")
]);

/**
 * Builds the catalog from the OpenAPI registry, keeping the operations the
 * router serves. Call it after every router module has been imported (they
 * register their paths on import).
 */
export function buildOperationCatalog(router: Router): OperationCatalog {
    const served = servedOperations(router);
    const operations: Operation[] = [];
    for (const def of registry.definitions) {
        if (def.type !== "route") continue;
        const route = def.route;
        const method = route.method.toUpperCase() as HttpMethod;
        if (!METHODS.has(method)) continue;
        const key = operationKey(method, route.path);
        if (!served(key)) continue;
        if (NOT_FOR_MCP.has(key)) continue;
        const tags = (route.tags ?? []) as string[];
        const description = route.description ?? route.summary ?? "";
        const bodyContent = (route.request?.body as any)?.content?.[
            "application/json"
        ];
        operations.push({
            key,
            method,
            path: route.path,
            description,
            tags,
            deprecated:
                route.deprecated === true ||
                tags.some((t) => t.includes("Legacy")) ||
                /deprecated/i.test(description),
            params: route.request?.params as z.ZodType | undefined,
            query: route.request?.query as z.ZodType | undefined,
            body: bodyContent?.schema as z.ZodType | undefined
        });
    }
    return new OperationCatalog(operations);
}

/**
 * Whether a value passes an operation's schema the way the route checks it.
 * OpenAPI joins some bodies with an intersection (an HTTP-or-raw update)
 * while the route validates against one side, so either side passing is
 * enough. Path and query values reach routes as strings, which some
 * documented schemas type as numbers, so both forms are tried.
 */
export function schemaAccepts(schema: z.ZodType, value: unknown): boolean {
    if (schema.safeParse(value).success) return true;
    const def = (schema as any)._zod?.def;
    if (def?.type === "intersection") {
        return (
            schemaAccepts(def.left, value) || schemaAccepts(def.right, value)
        );
    }
    return false;
}

/** like schemaAccepts, for path params or a query: tries values as strings too */
export function paramsAccepted(
    schema: z.ZodType,
    value: Record<string, unknown> = {}
): boolean {
    if (schemaAccepts(schema, value)) return true;
    const strings = Object.fromEntries(
        Object.entries(value)
            .filter(([, v]) => v !== undefined)
            .map(([k, v]) => [k, Array.isArray(v) ? v.map(String) : String(v)])
    );
    return schemaAccepts(schema, strings);
}
