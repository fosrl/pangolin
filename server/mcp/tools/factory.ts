import { z } from "zod";
import type { OperationCatalog, OperationKey } from "../operations";
import { objectShape } from "../operations";
import {
    defineTool,
    type AnyTool,
    type ToolContext,
    type ToolKind
} from "../tool";

/**
 * A tool that is one integration API operation, with its inputs taken from
 * the route's own params, query and body schemas: path params, query fields
 * and body fields all become top-level inputs. Used for the many tools where
 * the product meaning is already one route (get a site, update a role...).
 * The value of these tools is the name and description written for the
 * agent; the fields stay in sync with the API on their own.
 */
export function operationTool(opts: {
    name: string;
    title: string;
    description: string;
    kind: ToolKind;
    idempotent?: boolean;
    op: OperationKey;
    /** body fields to offer (default: all of them) */
    bodyFields?: readonly string[];
    /** body fields to leave out */
    omitBodyFields?: readonly string[];
    /** query fields to offer (default: all of them) */
    queryFields?: readonly string[];
    /** body values the tool always sends */
    fixedBody?: Record<string, unknown>;
    /** better descriptions for inputs, by name */
    describe?: Record<string, string>;
    /** make an optional body field required for this tool */
    require?: readonly string[];
    /** reshape the API's response (add links, drop noise) */
    present?: (
        data: any,
        input: Record<string, unknown>,
        ctx: ToolContext
    ) => unknown;
}): AnyTool {
    let split: { params: string[]; query: string[]; body: string[] } = {
        params: [],
        query: [],
        body: []
    };

    return defineTool<z.ZodObject>({
        name: opts.name,
        title: opts.title,
        description: opts.description,
        kind: opts.kind,
        idempotent: opts.idempotent,
        operations: [opts.op],
        input: (catalog: OperationCatalog) => {
            const op = catalog.get(opts.op);
            const shape: Record<string, z.ZodType> = {};
            split = { params: [], query: [], body: [] };

            const paramShape = objectShape(op.params) ?? {};
            for (const [name, schema] of Object.entries(paramShape)) {
                shape[name] = schema;
                split.params.push(name);
            }

            const queryShape = objectShape(op.query) ?? {};
            for (const [name, schema] of Object.entries(queryShape)) {
                if (opts.queryFields && !opts.queryFields.includes(name)) {
                    continue;
                }
                if (name in shape) continue;
                shape[name] = schema.optional();
                split.query.push(name);
            }

            const bodyShape = objectShape(op.body) ?? {};
            if (op.body && !objectShape(op.body)) {
                throw new Error(
                    `${opts.op} has a body that is not an object; write a custom tool`
                );
            }
            for (const [name, schema] of Object.entries(bodyShape)) {
                if (opts.bodyFields && !opts.bodyFields.includes(name)) {
                    continue;
                }
                if (opts.omitBodyFields?.includes(name)) continue;
                if (opts.fixedBody && name in opts.fixedBody) continue;
                if (name in shape) {
                    throw new Error(
                        `${opts.op}: body field "${name}" clashes with a path or query input; omit it or write a custom tool`
                    );
                }
                let s = schema;
                if (opts.require?.includes(name)) {
                    s = unwrapOptional(s);
                }
                shape[name] = s;
                split.body.push(name);
            }
            for (const name of opts.bodyFields ?? []) {
                if (!(name in bodyShape)) {
                    throw new Error(`${opts.op} has no body field "${name}"`);
                }
            }

            for (const [name, text] of Object.entries(opts.describe ?? {})) {
                if (!shape[name]) {
                    throw new Error(
                        `${opts.name}: describe() names unknown input "${name}"`
                    );
                }
                shape[name] = shape[name].describe(text);
            }
            return z.object(shape);
        },
        run: async (_input, ctx, raw) => {
            // forward what the agent sent rather than the parsed values: the
            // route parses them itself, and some of its schemas transform
            // values (dates to epoch seconds) in ways that don't round-trip
            const args = raw;
            const params: Record<string, string | number> = {};
            for (const name of split.params) {
                if (args[name] !== undefined) {
                    params[name] = args[name] as string | number;
                }
            }
            const query: Record<string, unknown> = {};
            for (const name of split.query) {
                if (args[name] !== undefined) query[name] = args[name];
            }
            let body: Record<string, unknown> | undefined;
            if (split.body.length > 0 || opts.fixedBody) {
                body = { ...(opts.fixedBody ?? {}) };
                for (const name of split.body) {
                    if (args[name] !== undefined) body[name] = args[name];
                }
            }
            const data = await ctx.api.call(opts.op, { params, query, body });
            return opts.present ? opts.present(data, args, ctx) : data;
        }
    });
}

function unwrapOptional(schema: z.ZodType): z.ZodType {
    let s: any = schema;
    for (let i = 0; i < 5; i++) {
        const t = s?._zod?.def?.type;
        if (t === "optional" || t === "default" || t === "prefault") {
            s = s._zod.def.innerType;
            continue;
        }
        break;
    }
    return s;
}
