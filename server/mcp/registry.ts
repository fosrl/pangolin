import { z } from "zod";
import type { OperationCatalog } from "./operations";
import type { AnyTool } from "./tool";

/**
 * A tool ready to serve: its input schema built from the catalog and turned
 * into JSON Schema once, not on every request.
 */
export type PreparedTool = {
    tool: AnyTool;
    schema: z.ZodObject;
    jsonSchema: Record<string, unknown>;
};

export type ToolFilter = {
    readOnly: boolean;
    genericApiTools: boolean;
};

/** tools that need a server option turned on */
export const GENERIC_API_TOOL_NAMES = new Set([
    "search_api_operations",
    "describe_api_operation",
    "call_api_operation"
]);

export function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
    const json = z.toJSONSchema(schema, {
        io: "input",
        unrepresentable: "any",
        target: "draft-2020-12"
    }) as Record<string, unknown>;
    delete json.$schema;
    if (json.type !== "object") {
        throw new Error("tool input must be an object");
    }
    return json;
}

/**
 * Prepares every tool whose operations this build serves. A tool whose input
 * can't be built (a field it names left its route) throws here, which the
 * tests catch before release.
 */
export function prepareTools(
    tools: readonly AnyTool[],
    catalog: OperationCatalog
): PreparedTool[] {
    const names = new Set<string>();
    const prepared: PreparedTool[] = [];
    for (const tool of tools) {
        if (names.has(tool.name)) {
            throw new Error(`Duplicate MCP tool name: ${tool.name}`);
        }
        names.add(tool.name);
        if (!tool.operations.every((op) => catalog.has(op))) continue;
        let schema: z.ZodObject;
        try {
            schema = tool.input(catalog);
        } catch (e) {
            throw new Error(
                `MCP tool ${tool.name}: could not build its input: ${(e as Error).message}`
            );
        }
        prepared.push({ tool, schema, jsonSchema: toJsonSchema(schema) });
    }
    return prepared;
}

export function isAllowed(tool: AnyTool, filter: ToolFilter): boolean {
    return (
        (!filter.readOnly ||
            tool.kind === "read" ||
            tool.enforcesReadOnly === true) &&
        (filter.genericApiTools || !GENERIC_API_TOOL_NAMES.has(tool.name))
    );
}

export function filterTools(
    tools: readonly PreparedTool[],
    filter: ToolFilter
): PreparedTool[] {
    return tools.filter((t) => isAllowed(t.tool, filter));
}
