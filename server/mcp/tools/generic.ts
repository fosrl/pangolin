import { z } from "zod";
import { fromError } from "zod-validation-error";
import {
    operationKey,
    paramsAccepted,
    schemaAccepts,
    type Operation,
    type OperationKey
} from "../operations";
import { defineTool, type AnyTool } from "../tool";

/**
 * The generic fallback: find, read and call any integration API operation.
 * The product tools cover the common jobs; these reach everything else (the
 * API has a few hundred operations). They can be turned off with
 * mcp.generic_api_tools in the server config.
 */

function summary(op: Operation) {
    return {
        operation: op.key,
        description: op.description,
        tags: op.tags,
        ...(op.deprecated ? { deprecated: true } : {})
    };
}

function jsonOf(schema: z.ZodType | undefined) {
    if (!schema) return undefined;
    try {
        return z.toJSONSchema(schema, {
            io: "input",
            unrepresentable: "any"
        });
    } catch {
        return undefined;
    }
}

function explain(schema: z.ZodType, value: unknown): string {
    const r = schema.safeParse(value ?? {});
    return r.success ? "invalid" : fromError(r.error).toString();
}

const searchApiOperations = defineTool({
    name: "search_api_operations",
    title: "Search API operations",
    description:
        'Find Pangolin integration API operations for a job no other tool covers. Matches words against each operation\'s path, description and tag (e.g. "mtls certificate", "login page branding", "invitation"). Returns operation keys like "POST /public-resource/{resourceId}" for describe_api_operation and call_api_operation. Prefer the dedicated tools when one fits.',
    kind: "read",
    operations: [],
    input: () =>
        z.object({
            query: z
                .string()
                .optional()
                .describe("Words to match; all must appear."),
            tag: z
                .string()
                .optional()
                .describe(
                    'Only this area, e.g. "Site", "Public Resource", "Private Resource", "Client", "User", "Role", "Logs".'
                ),
            includeDeprecated: z.boolean().optional()
        }),
    run: async ({ query, tag, includeDeprecated }, ctx) => {
        const words = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
        const results = ctx.catalog.all().filter((op) => {
            if (op.deprecated && !includeDeprecated) return false;
            if (
                tag &&
                !op.tags.some((t) => t.toLowerCase() === tag.toLowerCase())
            ) {
                return false;
            }
            const text = `${op.key} ${op.description} ${op.tags.join(
                " "
            )}`.toLowerCase();
            return words.every((w) => text.includes(w));
        });
        return {
            count: results.length,
            operations: results.slice(0, 50).map(summary),
            ...(results.length > 50
                ? { note: "Showing the first 50; narrow the search." }
                : {}),
            tags: tag
                ? undefined
                : [...new Set(ctx.catalog.all().flatMap((o) => o.tags))]
        };
    }
});

const operationInput = z
    .string()
    .describe(
        'The operation: HTTP method and path as search_api_operations returns it, e.g. "GET /org/{orgId}/sites".'
    );

function findOperation(
    catalog: {
        has(k: OperationKey): boolean;
        variants(k: OperationKey): Operation[];
    },
    operation: string
): Operation[] {
    const space = operation.trim().indexOf(" ");
    if (space < 0) {
        throw new Error(
            'Give the operation as "<METHOD> <path>", e.g. "GET /org/{orgId}/sites".'
        );
    }
    const key = operationKey(
        operation.slice(0, space),
        operation.slice(space + 1).trim()
    );
    const variants = catalog.variants(key);
    if (!variants.length) {
        throw new Error(
            `No operation ${key} on this server. Use search_api_operations to find one.`
        );
    }
    return variants;
}

const describeApiOperation = defineTool({
    name: "describe_api_operation",
    title: "Describe API operation",
    description:
        "Get the full input of an integration API operation: path parameters, query parameters and request body as JSON Schema, with field descriptions. Call it before call_api_operation.",
    kind: "read",
    operations: [],
    input: () => z.object({ operation: operationInput }),
    run: async ({ operation }, ctx) => {
        const variants = findOperation(ctx.catalog, operation);
        return variants.map((op) => ({
            ...summary(op),
            pathParams: jsonOf(op.params),
            query: jsonOf(op.query),
            body: jsonOf(op.body)
        }));
    }
});

const callApiOperation = defineTool({
    name: "call_api_operation",
    title: "Call API operation",
    description:
        "Call any Pangolin integration API operation directly, for jobs the dedicated tools don't cover. The input is checked against the operation's schema first (see describe_api_operation). Runs with this API key's permissions, like every tool. Changes made here are as real as any other: confirm deletes and replacements with the user. On read-only connections only GET operations are allowed.",
    kind: "destructive",
    enforcesReadOnly: true,
    callsAnyOperation: true,
    operations: [],
    input: () =>
        z.object({
            operation: operationInput,
            pathParams: z
                .record(z.string(), z.union([z.string(), z.number()]))
                .optional()
                .describe(
                    'Values for the {placeholders} in the path, e.g. {"orgId": "acme"}.'
                ),
            query: z.record(z.string(), z.unknown()).optional(),
            body: z.unknown().optional()
        }),
    run: async ({ operation, pathParams, query, body }, ctx) => {
        const variants = findOperation(ctx.catalog, operation);
        const op = variants[0];
        if (ctx.readOnly && op.method !== "GET") {
            throw new Error(
                "This connection is read-only: only GET operations can be called."
            );
        }

        const problems: string[] = [];
        if (op.params && !paramsAccepted(op.params, pathParams)) {
            problems.push(`path params: ${explain(op.params, pathParams)}`);
        }
        if (op.query && !paramsAccepted(op.query, query)) {
            problems.push(`query: ${explain(op.query, query)}`);
        }
        // several registry entries can share a route (e.g. YAML and JSON
        // bodies); the body may match any of them
        const bodies = variants.filter((v) => v.body);
        if (
            bodies.length &&
            !bodies.some((v) => schemaAccepts(v.body!, body ?? {}))
        ) {
            problems.push(`body: ${explain(bodies[0].body!, body)}`);
        }
        if (problems.length) {
            throw new Error(
                `Input doesn't match ${op.key}:\n${problems.join("\n")}\nUse describe_api_operation for its schema.`
            );
        }

        return ctx.api.call(op.key, {
            params: pathParams,
            query,
            body: op.method === "GET" ? undefined : (body ?? {})
        });
    }
});

export const genericTools: AnyTool[] = [
    searchApiOperations,
    describeApiOperation,
    callApiOperation
];
