import type { OpenApiDocument } from "./document";

const METHODS = ["get", "put", "post", "patch", "delete"] as const;

// The parts of an Express 5 router layer used to match a path the way a
// request would be dispatched.
type Layer = {
    match(path: string): boolean;
    path?: string;
    route?: { _handlesMethod(method: string): boolean };
    handle?: { stack?: Layer[] };
};

// Express's types leave out Layer.match, so routers are taken as any stack.
type RouterLike = { stack: readonly unknown[] };

/**
 * Reports whether one of the routers has a route for method and path,
 * following nested routers the way Express does. path must be concrete
 * (no {placeholders}).
 */
export function routersHandle(
    routers: RouterLike[],
    method: string,
    path: string
): boolean {
    return routers.some((router) =>
        stackHandles(router.stack as Layer[], method, path)
    );
}

function stackHandles(stack: Layer[], method: string, path: string): boolean {
    for (const layer of stack) {
        if (!layer.match(path)) {
            continue;
        }
        if (layer.route) {
            if (layer.route._handlesMethod(method)) {
                return true;
            }
            continue;
        }
        // A router mounted with .use(): match the rest of the path in it.
        const nested = layer.handle?.stack;
        if (Array.isArray(nested)) {
            let rest = path.slice((layer.path ?? "").length);
            if (!rest.startsWith("/")) {
                rest = "/" + rest;
            }
            if (stackHandles(nested, method, rest)) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Fills each {placeholder} with a value no route uses as a literal segment,
 * so only parameter segments can match it.
 */
export function samplePath(templatePath: string): string {
    return templatePath.replace(/\{[^}]+\}/g, "openapi-sample-value");
}

export type ExternalDocumentOptions = {
    routers: RouterLike[];
    sessionCookieName: string;
};

export const SESSION_AUTH = "Session";
export const CSRF_HEADER = "CSRF Header";

/**
 * Turns the integration API document into one for the dashboard API under
 * /api/v1: only the operations the routers serve are kept, and they are
 * authenticated with the dashboard session cookie and the CSRF header
 * instead of an API key.
 */
export function buildExternalOpenApiDocument(
    base: OpenApiDocument,
    options: ExternalDocumentOptions
): OpenApiDocument {
    const doc = structuredClone(base);

    doc.info = {
        ...doc.info,
        title: "Pangolin API",
        description:
            "The API the Pangolin dashboard and CLI use, served under /api/v1. " +
            "Requests are authenticated with the session cookie set when " +
            "signing in, and every request other than GET must send the " +
            "header X-CSRF-Token: x-csrf-protection. Responses are JSON " +
            "wrapped in {data, success, error, message, status}."
    };
    doc.servers = [{ url: "/api/v1" }];
    doc.components = {
        ...doc.components,
        securitySchemes: {
            [SESSION_AUTH]: {
                type: "apiKey",
                in: "cookie",
                name: options.sessionCookieName
            },
            [CSRF_HEADER]: {
                type: "apiKey",
                in: "header",
                name: "X-CSRF-Token",
                description:
                    'Must be "x-csrf-protection" on every request other than GET.'
            }
        }
    };

    const security = [{ [SESSION_AUTH]: [], [CSRF_HEADER]: [] }];
    const paths: NonNullable<OpenApiDocument["paths"]> = {};
    const usedTags = new Set<string>();

    for (const [path, item] of Object.entries(doc.paths ?? {})) {
        const filtered = { ...item };
        let served = false;
        for (const method of METHODS) {
            const op = filtered[method];
            if (!op) {
                continue;
            }
            if (
                !routersHandle(
                    options.routers,
                    method.toUpperCase(),
                    samplePath(path)
                )
            ) {
                delete filtered[method];
                continue;
            }
            op.security = security;
            op.tags?.forEach((t) => usedTags.add(t));
            served = true;
        }
        if (served) {
            paths[path] = filtered;
        }
    }

    doc.paths = paths;
    doc.tags = doc.tags?.filter((t) => usedTags.has(t.name));
    return doc;
}
