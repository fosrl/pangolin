import type {
    IrBlock,
    IrDocumentBlock,
    IrImageBlock,
    IrImageSource,
    IrMessage,
    IrReasoningEffort,
    IrRequest,
    IrResponse,
    IrStopReason,
    IrStreamEvent,
    IrTextBlock,
    IrTool,
    IrToolChoice,
    IrUsage
} from "@server/lib/aiTranslation/ir";
import { emptyIrUsage } from "@server/lib/aiTranslation/ir";
import {
    JsonArrayStreamParser,
    SseParser
} from "@server/lib/aiTranslation/sse";
import {
    TranslationError,
    type ClientAdapter,
    type RenderRequestContext,
    type RenderedRequest,
    type ResponseContext,
    type StreamDecoder,
    type StreamEncoder,
    type UpstreamAdapter
} from "@server/lib/aiTranslation/types";
import {
    asNumber,
    asString,
    effortToBudget,
    effortUpToHigh,
    isRecord,
    noteParam,
    noteUnknownKeys,
    parseToolArguments,
    randomId,
    THOUGHT_SIG_SEPARATOR
} from "@server/lib/aiTranslation/util";

// Google Gemini `generateContent` / `streamGenerateContent`, spoken by the
// Gemini API (`/v1beta/models/{model}:generateContent`) and by Vertex AI
// (`/v1/projects/{p}/locations/{l}/publishers/google/models/{m}:...`).
//
// Design notes
//
// Thought signatures. Gemini 2.5+ returns an opaque `thoughtSignature` on
// parts (notably the first functionCall of a step) and Gemini 3 rejects a
// function-calling history that doesn't echo it back. The IR has no field for
// it on tool calls, so it travels inside the IR tool_use id:
//
//     <base>__ts__<base64url(signature)>
//
// The id round-trips through every client format (ids are opaque strings
// clients echo back), it is stateless (works across gateway instances and
// restarts), and base64url keeps it inside [A-Za-z0-9_-] so the Anthropic
// adapter's id sanitizing leaves it intact. The cost is long tool ids.
// Function call ids Gemini itself issued get a `gi_` prefix on <base>, so the
// upstream renderer knows it can send them back as `functionCall.id`; ids
// from other providers are left off the Gemini request (Gemini pairs calls
// and responses by order and name). When a Gemini 3 request has a model
// turn with function calls and no signature at all (history from another
// provider, or one a client dropped), the documented validator-skip value is
// sent instead so the request isn't rejected.
//
// Signatures on thought parts go into IrThinkingBlock.signature with a
// `gemini:` prefix, so a signature from another provider (Anthropic) is never
// sent to Gemini and vice versa only Gemini signatures are rendered to Gemini
// clients. Signatures on plain text parts are optional to echo per Google's
// docs and are dropped.
//
// Schemas. Current models (Gemini 2.5+, all of Vertex's current Gemini
// models) accept standard JSON Schema through `parametersJsonSchema` /
// `responseJsonSchema`, so tool and response schemas are sent there
// unchanged (minus `$schema`). Gemini 1.x / 2.0 only have the OpenAPI-subset
// `parameters` / `responseSchema`; for those the schema is sanitized (refs
// inlined, unsupported keywords dropped, `type: [x, "null"]` -> nullable).
// When parsing a client request both forms are accepted; `parameters` types
// are lowercased and `nullable` turned into a JSON Schema null type.

const GEMINI_ID_PREFIX = "gi_";
const THINKING_SIG_PREFIX = "gemini:";
// Documented by Google for histories whose signatures are unavailable.
const SKIP_SIGNATURE_VALIDATOR = "skip_thought_signature_validator";

const KNOWN_REQUEST_KEYS = new Set([
    "contents",
    "systemInstruction",
    "system_instruction",
    "tools",
    "toolConfig",
    "tool_config",
    "generationConfig",
    "generation_config",
    // Accepted and ignored: no equivalent, and the provider's own defaults
    // apply.
    "safetySettings",
    "safety_settings"
]);

// ---------------------------------------------------------------------------
// Small helpers

function snakeCase(key: string): string {
    return key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

/** Reads a proto-JSON field, which may be spelled camelCase or snake_case. */
function field(obj: Record<string, unknown>, key: string): unknown {
    if (obj[key] !== undefined) return obj[key];
    return obj[snakeCase(key)];
}

function recordField(
    obj: Record<string, unknown>,
    key: string
): Record<string, unknown> | undefined {
    const v = field(obj, key);
    return isRecord(v) ? v : undefined;
}

export function encodeToolId(base: string, signature?: string): string {
    return signature
        ? `${base}${THOUGHT_SIG_SEPARATOR}${Buffer.from(signature, "utf8").toString("base64url")}`
        : base;
}

export function decodeToolId(id: string): {
    base: string;
    signature?: string;
} {
    const at = id.indexOf(THOUGHT_SIG_SEPARATOR);
    if (at === -1) return { base: id };
    const encoded = id.slice(at + THOUGHT_SIG_SEPARATOR.length);
    const signature = Buffer.from(encoded, "base64url").toString("utf8");
    return { base: id.slice(0, at), signature: signature || undefined };
}

function geminiSignatureOf(signature: string | undefined): string | undefined {
    return signature?.startsWith(THINKING_SIG_PREFIX)
        ? signature.slice(THINKING_SIG_PREFIX.length) || undefined
        : undefined;
}

function stripModelsPrefix(model: string): string {
    return model.startsWith("models/") ? model.slice("models/".length) : model;
}

type ModelInfo = {
    major: number | null;
    minor: number;
    pro: boolean;
    flash: boolean;
};

function modelInfo(model: string): ModelInfo {
    const m = /gemini-(\d+)(?:\.(\d+))?/i.exec(model);
    return {
        major: m ? Number(m[1]) : null,
        minor: m && m[2] ? Number(m[2]) : 0,
        pro: /-pro\b/i.test(model),
        flash: /-flash\b/i.test(model)
    };
}

function usesLegacySchema(info: ModelInfo): boolean {
    return (
        info.major !== null &&
        (info.major < 2 || (info.major === 2 && info.minor === 0))
    );
}

const MIME_BY_EXT: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    heic: "image/heic",
    heif: "image/heif",
    pdf: "application/pdf",
    txt: "text/plain",
    md: "text/markdown",
    html: "text/html",
    csv: "text/csv",
    json: "application/json",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    mp4: "video/mp4",
    mov: "video/quicktime",
    webm: "video/webm"
};

function guessMimeType(url: string, fallback: string): string {
    const path = url.split(/[?#]/)[0];
    const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
    return (ext && MIME_BY_EXT[ext]) || fallback;
}

// ---------------------------------------------------------------------------
// Schemas

/** Gemini OpenAPI-subset schema -> JSON Schema (lowercase types, nullable). */
export function geminiSchemaToJsonSchema(schema: unknown): unknown {
    if (Array.isArray(schema)) return schema.map(geminiSchemaToJsonSchema);
    if (!isRecord(schema)) return schema;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(schema)) {
        if (key === "type" && typeof value === "string") {
            out.type = value.toLowerCase();
        } else if (key === "nullable") {
            continue;
        } else if (key === "properties" && isRecord(value)) {
            out.properties = Object.fromEntries(
                Object.entries(value).map(([k, v]) => [
                    k,
                    geminiSchemaToJsonSchema(v)
                ])
            );
        } else if (key === "items" || key === "anyOf") {
            out[key] = geminiSchemaToJsonSchema(value);
        } else {
            out[key] = value;
        }
    }
    if (schema.nullable === true && typeof out.type === "string") {
        out.type = [out.type, "null"];
    }
    return out;
}

const OPENAPI_SCHEMA_KEYS = new Set([
    "type",
    "format",
    "title",
    "description",
    "nullable",
    "enum",
    "items",
    "maxItems",
    "minItems",
    "properties",
    "required",
    "minProperties",
    "maxProperties",
    "minLength",
    "maxLength",
    "pattern",
    "example",
    "anyOf",
    "propertyOrdering",
    "default",
    "minimum",
    "maximum"
]);

/** JSON Schema -> Gemini 1.x/2.0 OpenAPI-subset `parameters` schema. */
export function sanitizeOpenApiSchema(
    schema: unknown,
    defs: Record<string, unknown> = {},
    depth = 0
): Record<string, unknown> {
    if (!isRecord(schema) || depth > 32) return {};
    let s = schema;
    const localDefs = {
        ...defs,
        ...(isRecord(s.$defs) ? s.$defs : {}),
        ...(isRecord(s.definitions) ? s.definitions : {})
    };
    if (typeof s.$ref === "string") {
        const name = s.$ref.replace(/^#\/(\$defs|definitions)\//, "");
        const target = localDefs[name];
        if (!isRecord(target)) return {};
        s = {
            ...target,
            ...Object.fromEntries(
                Object.entries(s).filter(([k]) => k !== "$ref")
            )
        };
    }
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(s)) {
        if (!OPENAPI_SCHEMA_KEYS.has(key)) continue;
        switch (key) {
            case "type":
                if (Array.isArray(value)) {
                    const types = value.filter((t) => t !== "null");
                    if (types.length < value.length) out.nullable = true;
                    if (typeof types[0] === "string") out.type = types[0];
                } else if (typeof value === "string" && value !== "null") {
                    out.type = value;
                }
                break;
            case "properties":
                if (isRecord(value)) {
                    out.properties = Object.fromEntries(
                        Object.entries(value).map(([k, v]) => [
                            k,
                            sanitizeOpenApiSchema(v, localDefs, depth + 1)
                        ])
                    );
                }
                break;
            case "items":
                out.items = sanitizeOpenApiSchema(value, localDefs, depth + 1);
                break;
            case "anyOf":
                if (Array.isArray(value)) {
                    const branches = value.filter(
                        (v) => !(isRecord(v) && v.type === "null")
                    );
                    if (branches.length < value.length) out.nullable = true;
                    if (branches.length === 1) {
                        Object.assign(
                            out,
                            sanitizeOpenApiSchema(
                                branches[0],
                                localDefs,
                                depth + 1
                            )
                        );
                    } else {
                        out.anyOf = branches.map((v) =>
                            sanitizeOpenApiSchema(v, localDefs, depth + 1)
                        );
                    }
                }
                break;
            case "enum":
                if (Array.isArray(value)) {
                    out.enum = value.filter((v) => v !== null).map(String);
                }
                break;
            default:
                out[key] = value;
        }
    }
    if ("const" in s && out.enum === undefined && s.const != null) {
        out.enum = [String(s.const)];
    }
    if (out.enum !== undefined && out.type === undefined) out.type = "string";
    return out;
}

function cleanJsonSchema(
    schema: Record<string, unknown>
): Record<string, unknown> {
    const { $schema: _ignored, ...rest } = schema;
    return rest;
}

// ---------------------------------------------------------------------------
// Parsing (client side)

type PendingCall = { id: string; base: string; name: string; used: boolean };

function parseMediaPart(
    part: Record<string, unknown>
): IrImageBlock | IrDocumentBlock | null {
    const inline = recordField(part, "inlineData");
    if (inline) {
        const mimeType =
            asString(field(inline, "mimeType")) ?? "application/octet-stream";
        const source: IrImageSource = {
            kind: "base64",
            mediaType: mimeType,
            data: asString(inline.data) ?? ""
        };
        return mimeType.startsWith("image/")
            ? { type: "image", source }
            : {
                  type: "document",
                  source,
                  filename: asString(field(inline, "displayName"))
              };
    }
    const file = recordField(part, "fileData");
    if (file) {
        const uri = asString(field(file, "fileUri")) ?? "";
        const mimeType = asString(field(file, "mimeType")) ?? "";
        const source: IrImageSource = { kind: "url", url: uri };
        return mimeType.startsWith("image/") ||
            (!mimeType && guessMimeType(uri, "").startsWith("image/"))
            ? { type: "image", source }
            : {
                  type: "document",
                  source,
                  filename: asString(field(file, "displayName"))
              };
    }
    return null;
}

function functionResponseContent(response: unknown): {
    text: string;
    isError?: boolean;
} {
    if (isRecord(response)) {
        const keys = Object.keys(response);
        if (keys.length === 1 && keys[0] === "content") {
            if (typeof response.content === "string") {
                return { text: response.content };
            }
        }
        if (keys.length === 1 && keys[0] === "error") {
            return {
                text:
                    typeof response.error === "string"
                        ? response.error
                        : JSON.stringify(response.error),
                isError: true
            };
        }
    }
    return { text: JSON.stringify(response ?? {}) };
}

function parseContents(contents: unknown[], ignored: string[]): IrMessage[] {
    const messages: IrMessage[] = [];
    // Function calls not yet answered, in order, for matching responses
    // that carry no id.
    let pending: PendingCall[] = [];

    const push = (role: "user" | "assistant", blocks: IrBlock[]) => {
        if (blocks.length === 0) return;
        const last = messages[messages.length - 1];
        if (last && last.role === role) {
            last.content.push(...blocks);
        } else {
            messages.push({ role, content: blocks });
        }
    };

    for (const c of contents) {
        if (!isRecord(c)) continue;
        const role = c.role === "model" ? "assistant" : "user";
        const parts = Array.isArray(c.parts) ? c.parts : [];
        if (role === "assistant") pending = pending.filter((p) => !p.used);
        const blocks: IrBlock[] = [];
        for (const part of parts) {
            if (!isRecord(part)) continue;
            const signature = asString(field(part, "thoughtSignature"));
            const call = recordField(part, "functionCall");
            const response = recordField(part, "functionResponse");
            if (call) {
                const name = asString(call.name) ?? "tool";
                const base = asString(call.id) || randomId("call_");
                const id = encodeToolId(base, signature);
                pending.push({ id, base, name, used: false });
                blocks.push({
                    type: "tool_use",
                    id,
                    name,
                    input: parseToolArguments(call.args)
                });
            } else if (response) {
                const name = asString(response.name);
                const given = asString(response.id);
                let match: PendingCall | undefined;
                if (given) {
                    match = pending.find((p) => !p.used && p.base === given);
                } else {
                    match =
                        pending.find((p) => !p.used && p.name === name) ??
                        pending.find((p) => !p.used);
                }
                if (match) match.used = true;
                const { text, isError } = functionResponseContent(
                    response.response
                );
                const content: Array<
                    IrTextBlock | IrImageBlock | IrDocumentBlock
                > = [{ type: "text", text }];
                if (Array.isArray(response.parts)) {
                    for (const inner of response.parts) {
                        if (!isRecord(inner)) continue;
                        const media = parseMediaPart(inner);
                        if (media) content.push(media);
                    }
                }
                blocks.push({
                    type: "tool_result",
                    toolUseId: match?.id ?? given ?? randomId("call_"),
                    name: name ?? match?.name,
                    content,
                    ...(isError ? { isError: true } : {})
                });
            } else if (part.thought === true) {
                const text = asString(part.text) ?? "";
                if (!text && !signature) continue;
                blocks.push({
                    type: "thinking",
                    text,
                    ...(signature
                        ? { signature: THINKING_SIG_PREFIX + signature }
                        : {})
                });
            } else if (typeof part.text === "string") {
                if (part.text) blocks.push({ type: "text", text: part.text });
            } else {
                const media = parseMediaPart(part);
                if (media) {
                    blocks.push(media);
                } else {
                    const kind = Object.keys(part).find(
                        (k) =>
                            k !== "thoughtSignature" &&
                            k !== "thought_signature"
                    );
                    if (kind) noteParam(ignored, `contents.parts.${kind}`);
                }
            }
        }
        push(role, blocks);
    }
    return messages;
}

function parseTools(raw: unknown, ignored: string[]): IrTool[] {
    const tools: IrTool[] = [];
    if (!Array.isArray(raw)) return tools;
    for (const t of raw) {
        if (!isRecord(t)) continue;
        for (const key of Object.keys(t)) {
            if (
                key === "functionDeclarations" ||
                key === "function_declarations"
            ) {
                continue;
            }
            noteParam(ignored, `tools.${key}`);
        }
        const decls = field(t, "functionDeclarations");
        if (!Array.isArray(decls)) continue;
        for (const d of decls) {
            if (!isRecord(d)) continue;
            const jsonSchema = field(d, "parametersJsonSchema");
            let inputSchema: Record<string, unknown>;
            if (isRecord(jsonSchema)) {
                inputSchema = jsonSchema;
            } else if (isRecord(d.parameters)) {
                inputSchema = geminiSchemaToJsonSchema(d.parameters) as Record<
                    string,
                    unknown
                >;
            } else {
                inputSchema = { type: "object", properties: {} };
            }
            tools.push({
                name: asString(d.name) ?? "tool",
                description: asString(d.description),
                inputSchema
            });
        }
    }
    return tools;
}

function parseToolConfig(
    raw: Record<string, unknown> | undefined,
    ignored: string[]
): IrToolChoice | undefined {
    const fcc = raw ? recordField(raw, "functionCallingConfig") : undefined;
    if (!fcc) return undefined;
    const allowed = field(fcc, "allowedFunctionNames");
    const names = Array.isArray(allowed)
        ? allowed.filter((n): n is string => typeof n === "string")
        : [];
    switch (asString(fcc.mode)?.toUpperCase()) {
        case "ANY":
            if (names.length === 1) return { type: "tool", name: names[0] };
            if (names.length > 1) {
                noteParam(
                    ignored,
                    "toolConfig.functionCallingConfig.allowedFunctionNames"
                );
            }
            return { type: "required" };
        case "NONE":
            return { type: "none" };
        case "AUTO":
        case "VALIDATED":
            return { type: "auto" };
        default:
            return undefined;
    }
}

const THINKING_LEVELS: Record<string, IrReasoningEffort> = {
    minimal: "minimal",
    low: "low",
    medium: "medium",
    high: "high"
};

const KNOWN_GENERATION_KEYS = new Set([
    "maxOutputTokens",
    "temperature",
    "topP",
    "topK",
    "stopSequences",
    "seed",
    "presencePenalty",
    "frequencyPenalty",
    "responseMimeType",
    "responseSchema",
    "responseJsonSchema",
    "thinkingConfig",
    "candidateCount"
]);

export function parseGeminiRequest(
    body: any,
    params: Record<string, string>,
    path: string
): IrRequest {
    if (!isRecord(body)) {
        throw new TranslationError("Request body must be a JSON object");
    }
    if (!Array.isArray(body.contents)) {
        throw new TranslationError("contents is required");
    }
    const ignored: string[] = [];
    noteUnknownKeys(body, KNOWN_REQUEST_KEYS, ignored);

    let model = params.model ?? "";
    if (!model) {
        model = /models\/([^/:?]+):/.exec(path)?.[1] ?? "";
    }
    model = stripModelsPrefix(decodeURIComponent(model));

    const system: IrTextBlock[] = [];
    const sys = field(body, "systemInstruction");
    if (typeof sys === "string") {
        if (sys) system.push({ type: "text", text: sys });
    } else if (isRecord(sys) && Array.isArray(sys.parts)) {
        for (const p of sys.parts) {
            if (isRecord(p) && typeof p.text === "string" && p.text) {
                system.push({ type: "text", text: p.text });
            }
        }
    }

    const messages = parseContents(body.contents, ignored);
    const tools = parseTools(field(body, "tools"), ignored);
    const toolChoice = parseToolConfig(
        recordField(body, "toolConfig"),
        ignored
    );

    const gen = recordField(body, "generationConfig") ?? {};
    for (const key of Object.keys(gen)) {
        const camel = key.replace(/_([a-z])/g, (_, c: string) =>
            c.toUpperCase()
        );
        if (!KNOWN_GENERATION_KEYS.has(camel) && gen[key] != null) {
            if (camel === "responseModalities") {
                const mods = gen[key];
                if (
                    Array.isArray(mods) &&
                    mods.every((m) => String(m).toUpperCase() === "TEXT")
                ) {
                    continue;
                }
            }
            noteParam(ignored, `generationConfig.${camel}`);
        }
    }
    const candidateCount = asNumber(field(gen, "candidateCount"));
    if (candidateCount !== undefined && candidateCount !== 1) {
        noteParam(ignored, "generationConfig.candidateCount");
    }

    let responseFormat: IrRequest["responseFormat"];
    const mime = asString(field(gen, "responseMimeType"));
    if (mime === "application/json") {
        const jsonSchema = field(gen, "responseJsonSchema");
        const schema = field(gen, "responseSchema");
        if (isRecord(jsonSchema)) {
            responseFormat = {
                type: "json_schema",
                name: "response",
                schema: jsonSchema
            };
        } else if (isRecord(schema)) {
            responseFormat = {
                type: "json_schema",
                name: "response",
                schema: geminiSchemaToJsonSchema(schema) as Record<
                    string,
                    unknown
                >
            };
        } else {
            responseFormat = { type: "json_object" };
        }
    } else if (mime && mime !== "text/plain") {
        noteParam(ignored, "generationConfig.responseMimeType");
    }

    let reasoning: IrRequest["reasoning"];
    const thinking = recordField(gen, "thinkingConfig");
    if (thinking) {
        const budget = asNumber(field(thinking, "thinkingBudget"));
        const level = asString(field(thinking, "thinkingLevel"))?.toLowerCase();
        const effort = level ? THINKING_LEVELS[level] : undefined;
        if (budget === 0) {
            reasoning = { enabled: false };
        } else if (budget !== undefined && budget > 0) {
            reasoning = { enabled: true, budgetTokens: budget };
        } else if (budget === -1 || effort) {
            reasoning = { enabled: true, ...(effort ? { effort } : {}) };
        } else if (field(thinking, "includeThoughts") === true) {
            reasoning = { enabled: true };
        }
    }

    const stops = field(gen, "stopSequences");
    return {
        model,
        system,
        messages,
        tools: tools.length > 0 ? tools : undefined,
        toolChoice,
        maxTokens: asNumber(field(gen, "maxOutputTokens")),
        temperature: asNumber(gen.temperature),
        topP: asNumber(field(gen, "topP")),
        topK: asNumber(field(gen, "topK")),
        stop: Array.isArray(stops)
            ? stops.filter((s): s is string => typeof s === "string")
            : undefined,
        seed: asNumber(gen.seed),
        presencePenalty: asNumber(field(gen, "presencePenalty")),
        frequencyPenalty: asNumber(field(gen, "frequencyPenalty")),
        responseFormat,
        reasoning,
        stream: path.includes(":streamGenerateContent"),
        ignoredParams: ignored
    };
}

// ---------------------------------------------------------------------------
// Rendering (provider side)

function renderMedia(
    source: IrImageSource,
    fallbackMime: string
): Record<string, unknown> {
    return source.kind === "base64"
        ? { inlineData: { mimeType: source.mediaType, data: source.data } }
        : {
              fileData: {
                  mimeType: guessMimeType(source.url, fallbackMime),
                  fileUri: source.url
              }
          };
}

function functionResponseBody(
    text: string,
    isError: boolean | undefined
): Record<string, unknown> {
    if (isError) return { error: text };
    try {
        const parsed = JSON.parse(text);
        if (isRecord(parsed)) return parsed;
    } catch {
        // not JSON
    }
    return { content: text };
}

type GeminiContent = {
    role: "user" | "model";
    parts: Record<string, unknown>[];
};

function renderContents(
    messages: IrMessage[],
    info: ModelInfo
): GeminiContent[] {
    const toolNames = new Map<string, string>();
    for (const m of messages) {
        for (const b of m.content) {
            if (b.type === "tool_use") toolNames.set(b.id, b.name);
        }
    }
    const out: GeminiContent[] = [];
    for (const message of messages) {
        const role = message.role === "assistant" ? "model" : "user";
        const responses: Record<string, unknown>[] = [];
        const parts: Record<string, unknown>[] = [];
        for (const block of message.content) {
            switch (block.type) {
                case "text":
                    if (block.text) parts.push({ text: block.text });
                    break;
                case "image":
                    parts.push(renderMedia(block.source, "image/jpeg"));
                    break;
                case "document":
                    parts.push(renderMedia(block.source, "application/pdf"));
                    break;
                case "tool_use": {
                    const { base, signature } = decodeToolId(block.id);
                    parts.push({
                        functionCall: {
                            ...(base.startsWith(GEMINI_ID_PREFIX)
                                ? { id: base.slice(GEMINI_ID_PREFIX.length) }
                                : {}),
                            name: block.name,
                            args: block.input
                        },
                        ...(signature ? { thoughtSignature: signature } : {})
                    });
                    break;
                }
                case "tool_result": {
                    const { base } = decodeToolId(block.toolUseId);
                    const text = block.content
                        .filter((c): c is IrTextBlock => c.type === "text")
                        .map((c) => c.text)
                        .join("");
                    responses.push({
                        functionResponse: {
                            ...(base.startsWith(GEMINI_ID_PREFIX)
                                ? { id: base.slice(GEMINI_ID_PREFIX.length) }
                                : {}),
                            name:
                                block.name ??
                                toolNames.get(block.toolUseId) ??
                                "tool",
                            response: functionResponseBody(text, block.isError)
                        }
                    });
                    for (const c of block.content) {
                        if (c.type === "image") {
                            parts.push(renderMedia(c.source, "image/jpeg"));
                        } else if (c.type === "document") {
                            parts.push(
                                renderMedia(c.source, "application/pdf")
                            );
                        }
                    }
                    break;
                }
                case "thinking": {
                    // Only Gemini-signed thinking goes back; the rest is
                    // dropped from the history.
                    const signature = geminiSignatureOf(block.signature);
                    if (role === "model" && signature) {
                        parts.push({
                            text: block.text,
                            thought: true,
                            thoughtSignature: signature
                        });
                    }
                    break;
                }
                case "redacted_thinking":
                    break;
            }
        }
        const all = [...responses, ...parts];
        if (all.length === 0) continue;
        const last = out[out.length - 1];
        if (last && last.role === role) {
            if (role === "user") {
                // functionResponse parts first, like a fresh user turn.
                last.parts = [
                    ...last.parts.filter((p) => p.functionResponse),
                    ...responses,
                    ...last.parts.filter((p) => !p.functionResponse),
                    ...parts
                ];
            } else {
                last.parts.push(...all);
            }
        } else {
            out.push({ role, parts: all });
        }
    }
    if (info.major !== null && info.major >= 3) {
        for (const c of out) {
            if (c.role !== "model") continue;
            const calls = c.parts.filter((p) => p.functionCall);
            if (calls.length > 0 && !calls.some((p) => p.thoughtSignature)) {
                calls[0].thoughtSignature = SKIP_SIGNATURE_VALIDATOR;
            }
        }
    }
    return out;
}

function renderToolConfig(
    choice: IrToolChoice | undefined
): Record<string, unknown> | undefined {
    switch (choice?.type) {
        case "auto":
            return { functionCallingConfig: { mode: "AUTO" } };
        case "none":
            return { functionCallingConfig: { mode: "NONE" } };
        case "required":
            return { functionCallingConfig: { mode: "ANY" } };
        case "tool":
            return {
                functionCallingConfig: {
                    mode: "ANY",
                    allowedFunctionNames: [choice.name]
                }
            };
        default:
            return undefined;
    }
}

function renderThinkingConfig(
    ir: IrRequest,
    info: ModelInfo
): Record<string, unknown> | undefined {
    const r = ir.reasoning;
    if (!r) return undefined;
    const gemini3 = info.major !== null && info.major >= 3;
    if (!r.enabled) {
        // Pro models can't turn thinking off; they keep thinking.
        if (info.pro) return undefined;
        return gemini3 ? { thinkingLevel: "minimal" } : { thinkingBudget: 0 };
    }
    const out: Record<string, unknown> = { includeThoughts: true };
    if (r.budgetTokens !== undefined) {
        const max = info.pro ? 32768 : 24576;
        out.thinkingBudget = Math.max(
            info.pro ? 128 : 1,
            Math.min(max, Math.round(r.budgetTokens))
        );
    } else if (r.effort) {
        const effort = effortUpToHigh(r.effort);
        if (gemini3) {
            out.thinkingLevel = info.flash
                ? effort
                : effort === "minimal" || effort === "low"
                  ? "low"
                  : "high";
        } else {
            out.thinkingBudget = effortToBudget(effort);
        }
    } else if (!gemini3) {
        out.thinkingBudget = -1;
    }
    return out;
}

export function renderGeminiBody(
    ir: IrRequest,
    model: string,
    dropped: string[],
    // The catalog's reasoning flag; null when unknown. A model the catalog
    // says can't think gets no thinking config.
    reasoningSupported: boolean | null = null
): Record<string, unknown> {
    const info = modelInfo(model);
    const legacy = usesLegacySchema(info);
    const body: Record<string, unknown> = {
        contents: renderContents(ir.messages, info)
    };
    if (ir.system.length > 0) {
        body.systemInstruction = {
            parts: ir.system.map((b) => ({ text: b.text }))
        };
    }
    if (ir.tools && ir.tools.length > 0) {
        body.tools = [
            {
                functionDeclarations: ir.tools.map((t) => ({
                    name: t.name,
                    ...(t.description ? { description: t.description } : {}),
                    ...(legacy
                        ? { parameters: sanitizeOpenApiSchema(t.inputSchema) }
                        : {
                              parametersJsonSchema: cleanJsonSchema(
                                  t.inputSchema
                              )
                          })
                }))
            }
        ];
        const toolConfig = renderToolConfig(ir.toolChoice);
        if (toolConfig) body.toolConfig = toolConfig;
    }
    if (ir.parallelToolCalls === false) {
        noteParam(dropped, "parallel_tool_calls");
    }

    const gen: Record<string, unknown> = {};
    if (ir.maxTokens !== undefined) gen.maxOutputTokens = ir.maxTokens;
    if (ir.temperature !== undefined) gen.temperature = ir.temperature;
    if (ir.topP !== undefined) gen.topP = ir.topP;
    if (ir.topK !== undefined) gen.topK = ir.topK;
    if (ir.stop && ir.stop.length > 0) gen.stopSequences = ir.stop;
    if (ir.seed !== undefined) gen.seed = ir.seed;
    if (ir.presencePenalty !== undefined)
        gen.presencePenalty = ir.presencePenalty;
    if (ir.frequencyPenalty !== undefined)
        gen.frequencyPenalty = ir.frequencyPenalty;
    if (ir.responseFormat?.type === "json_object") {
        gen.responseMimeType = "application/json";
    } else if (ir.responseFormat?.type === "json_schema") {
        gen.responseMimeType = "application/json";
        if (legacy) {
            gen.responseSchema = sanitizeOpenApiSchema(
                ir.responseFormat.schema
            );
        } else {
            gen.responseJsonSchema = cleanJsonSchema(ir.responseFormat.schema);
        }
    }
    if (reasoningSupported === false) {
        if (ir.reasoning?.enabled) noteParam(dropped, "reasoning");
    } else {
        const thinkingConfig = renderThinkingConfig(ir, info);
        if (thinkingConfig) gen.thinkingConfig = thinkingConfig;
    }
    if (Object.keys(gen).length > 0) body.generationConfig = gen;
    return body;
}

function upstreamModelId(ctx: RenderRequestContext): string {
    return encodeURIComponent(stripModelsPrefix(ctx.upstreamModel));
}

/** Gemini API (generativelanguage.googleapis.com). */
export const geminiUpstream: UpstreamAdapter = {
    renderRequest(ir, ctx): RenderedRequest {
        const dropped: string[] = [];
        const body = renderGeminiBody(
            ir,
            ctx.upstreamModel,
            dropped,
            ctx.modelCapabilities?.reasoning ?? null
        );
        const method = ir.stream
            ? "streamGenerateContent?alt=sse"
            : "generateContent";
        return {
            path: `/v1beta/models/${upstreamModelId(ctx)}:${method}`,
            body,
            headers: {},
            dropped
        };
    },
    parseResponse: parseGeminiResponse,
    createStreamDecoder: () => createGeminiStreamDecoder()
};

/** Gemini on Vertex AI: same body, project/location in the path. */
export const vertexGeminiUpstream: UpstreamAdapter = {
    renderRequest(ir, ctx): RenderedRequest {
        if (!ctx.vertex) {
            throw new TranslationError(
                "This Vertex AI provider has no project configured. Include /v1/projects/<project>/locations/<location> in its upstream URL or use a service account credential.",
                500,
                "internal"
            );
        }
        const dropped: string[] = [];
        const body = renderGeminiBody(
            ir,
            ctx.upstreamModel,
            dropped,
            ctx.modelCapabilities?.reasoning ?? null
        );
        const { project, location } = ctx.vertex;
        const method = ir.stream
            ? "streamGenerateContent?alt=sse"
            : "generateContent";
        return {
            path: `/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}/publishers/google/models/${upstreamModelId(ctx)}:${method}`,
            body,
            headers: {},
            dropped
        };
    },
    parseResponse: parseGeminiResponse,
    createStreamDecoder: () => createGeminiStreamDecoder()
};

// ---------------------------------------------------------------------------
// Responses

function mapFinishReason(reason: unknown): IrStopReason {
    switch (reason) {
        case "MAX_TOKENS":
            return "max_tokens";
        case "SAFETY":
        case "RECITATION":
        case "PROHIBITED_CONTENT":
        case "BLOCKLIST":
        case "SPII":
        case "IMAGE_SAFETY":
        case "IMAGE_PROHIBITED_CONTENT":
            return "content_filter";
        default:
            // STOP, MALFORMED_FUNCTION_CALL, OTHER, LANGUAGE, ...
            return "end_turn";
    }
}

export function parseGeminiUsage(usage: unknown): Partial<IrUsage> {
    if (!isRecord(usage)) return {};
    const prompt = asNumber(field(usage, "promptTokenCount")) ?? 0;
    const cached = asNumber(field(usage, "cachedContentTokenCount")) ?? 0;
    const toolPrompt = asNumber(field(usage, "toolUsePromptTokenCount")) ?? 0;
    const candidates = asNumber(field(usage, "candidatesTokenCount")) ?? 0;
    const thoughts = asNumber(field(usage, "thoughtsTokenCount")) ?? 0;
    return {
        inputTokens: Math.max(0, prompt - cached) + toolPrompt,
        outputTokens: candidates + thoughts,
        cacheReadTokens: cached,
        cacheWriteTokens: 0,
        reasoningTokens: thoughts
    };
}

function toolIdFromCall(
    call: Record<string, unknown>,
    signature: string | undefined
): string {
    const given = asString(call.id);
    return encodeToolId(
        given ? GEMINI_ID_PREFIX + given : randomId("call_"),
        signature
    );
}

export function parseGeminiResponse(body: any): IrResponse {
    if (!isRecord(body)) {
        throw new Error("Provider response is not a JSON object");
    }
    const candidate =
        Array.isArray(body.candidates) && isRecord(body.candidates[0])
            ? body.candidates[0]
            : undefined;
    const content: IrBlock[] = [];
    const parts =
        candidate &&
        isRecord(candidate.content) &&
        Array.isArray(candidate.content.parts)
            ? candidate.content.parts
            : [];
    for (const part of parts) {
        if (!isRecord(part)) continue;
        const signature = asString(field(part, "thoughtSignature"));
        const call = recordField(part, "functionCall");
        if (call) {
            content.push({
                type: "tool_use",
                id: toolIdFromCall(call, signature),
                name: asString(call.name) ?? "tool",
                input: parseToolArguments(call.args)
            });
        } else if (part.thought === true) {
            const text = asString(part.text) ?? "";
            const last = content[content.length - 1];
            if (last?.type === "thinking" && !last.signature) {
                last.text += text;
                if (signature) last.signature = THINKING_SIG_PREFIX + signature;
            } else if (text || signature) {
                content.push({
                    type: "thinking",
                    text,
                    ...(signature
                        ? { signature: THINKING_SIG_PREFIX + signature }
                        : {})
                });
            }
        } else if (typeof part.text === "string" && part.text) {
            const last = content[content.length - 1];
            if (last?.type === "text") last.text += part.text;
            else content.push({ type: "text", text: part.text });
        }
    }
    let stopReason: IrStopReason;
    const feedback = recordField(body, "promptFeedback");
    if (!candidate && feedback && field(feedback, "blockReason")) {
        stopReason = "content_filter";
    } else {
        stopReason = mapFinishReason(
            candidate ? field(candidate, "finishReason") : undefined
        );
        if (
            stopReason === "end_turn" &&
            content.some((b) => b.type === "tool_use")
        ) {
            stopReason = "tool_use";
        }
    }
    return {
        id: asString(field(body, "responseId")) ?? randomId("resp_"),
        model: asString(field(body, "modelVersion")) ?? "",
        content,
        stopReason,
        stopSequence: null,
        usage: {
            ...emptyIrUsage(),
            ...parseGeminiUsage(field(body, "usageMetadata"))
        }
    };
}

// ---------------------------------------------------------------------------
// Stream decoding (provider side)

function createChunkHandler() {
    let started = false;
    let nextIndex = 0;
    let textIndex: number | null = null;
    let thinkingIndex: number | null = null;
    let sawToolCall = false;
    let finished = false;
    let ended = false;

    const closeText = (out: IrStreamEvent[]) => {
        if (textIndex !== null) {
            out.push({ type: "block_stop", index: textIndex });
            textIndex = null;
        }
    };
    const closeThinking = (out: IrStreamEvent[]) => {
        if (thinkingIndex !== null) {
            out.push({ type: "block_stop", index: thinkingIndex });
            thinkingIndex = null;
        }
    };

    const handle = (chunk: unknown, out: IrStreamEvent[]) => {
        if (!isRecord(chunk)) return;
        if (isRecord(chunk.error)) {
            out.push({
                type: "error",
                message: asString(chunk.error.message) ?? "Provider error",
                status: asNumber(chunk.error.code)
            });
            return;
        }
        if (!started) {
            started = true;
            out.push({
                type: "start",
                id: asString(field(chunk, "responseId")),
                model: asString(field(chunk, "modelVersion"))
            });
        }
        const candidate =
            Array.isArray(chunk.candidates) && isRecord(chunk.candidates[0])
                ? chunk.candidates[0]
                : undefined;
        const parts =
            candidate &&
            isRecord(candidate.content) &&
            Array.isArray(candidate.content.parts)
                ? candidate.content.parts
                : [];
        for (const part of parts) {
            if (!isRecord(part)) continue;
            const signature = asString(field(part, "thoughtSignature"));
            const call = recordField(part, "functionCall");
            if (call) {
                closeThinking(out);
                closeText(out);
                sawToolCall = true;
                const index = nextIndex++;
                out.push(
                    {
                        type: "block_start",
                        index,
                        block: {
                            type: "tool_use",
                            id: toolIdFromCall(call, signature),
                            name: asString(call.name) ?? "tool"
                        }
                    },
                    {
                        type: "block_delta",
                        index,
                        delta: {
                            type: "tool_input",
                            partialJson: JSON.stringify(
                                parseToolArguments(call.args)
                            )
                        }
                    },
                    { type: "block_stop", index }
                );
            } else if (part.thought === true) {
                closeText(out);
                const text = asString(part.text) ?? "";
                if (!text && !signature) continue;
                if (thinkingIndex === null) {
                    thinkingIndex = nextIndex++;
                    out.push({
                        type: "block_start",
                        index: thinkingIndex,
                        block: { type: "thinking" }
                    });
                }
                if (text) {
                    out.push({
                        type: "block_delta",
                        index: thinkingIndex,
                        delta: { type: "thinking", text }
                    });
                }
                if (signature) {
                    out.push({
                        type: "block_delta",
                        index: thinkingIndex,
                        delta: {
                            type: "signature",
                            signature: THINKING_SIG_PREFIX + signature
                        }
                    });
                    // A signature ends the thinking block it signs.
                    closeThinking(out);
                }
            } else if (typeof part.text === "string" && part.text) {
                closeThinking(out);
                if (textIndex === null) {
                    textIndex = nextIndex++;
                    out.push({
                        type: "block_start",
                        index: textIndex,
                        block: { type: "text" }
                    });
                }
                out.push({
                    type: "block_delta",
                    index: textIndex,
                    delta: { type: "text", text: part.text }
                });
            }
        }
        const finishReason = candidate
            ? field(candidate, "finishReason")
            : undefined;
        const feedback = recordField(chunk, "promptFeedback");
        if (!finished && finishReason) {
            finished = true;
            closeThinking(out);
            closeText(out);
            let stopReason = mapFinishReason(finishReason);
            if (stopReason === "end_turn" && sawToolCall) {
                stopReason = "tool_use";
            }
            out.push({ type: "finish", stopReason });
        } else if (
            !finished &&
            !candidate &&
            feedback &&
            field(feedback, "blockReason")
        ) {
            finished = true;
            out.push({ type: "finish", stopReason: "content_filter" });
        }
        const usage = field(chunk, "usageMetadata");
        if (isRecord(usage)) {
            out.push({ type: "usage", usage: parseGeminiUsage(usage) });
        }
    };

    const finish = (out: IrStreamEvent[]) => {
        closeThinking(out);
        closeText(out);
        if (!ended) {
            ended = true;
            out.push({ type: "end" });
        }
    };
    return { handle, finish };
}

/**
 * Decodes `streamGenerateContent`: SSE (`alt=sse`, one GenerateContentResponse
 * per `data:` frame) or, when the body doesn't start like SSE, the default
 * JSON-array stream.
 */
export function createGeminiStreamDecoder(): StreamDecoder {
    const { handle, finish } = createChunkHandler();
    let mode: "sse" | "json" | null = null;
    let pending: Uint8Array[] = [];
    const sse = new SseParser();
    const json = new JsonArrayStreamParser();

    const feed = (chunk: Uint8Array, out: IrStreamEvent[]) => {
        if (mode === "sse") {
            for (const m of sse.push(chunk)) {
                try {
                    handle(JSON.parse(m.data), out);
                } catch {
                    // ignore unparsable frames
                }
            }
        } else if (mode === "json") {
            for (const value of json.push(chunk)) handle(value, out);
        }
    };

    const sniff = (): boolean => {
        for (const buf of pending) {
            for (const byte of buf) {
                // whitespace
                if (
                    byte === 0x20 ||
                    byte === 0x0a ||
                    byte === 0x0d ||
                    byte === 0x09
                ) {
                    continue;
                }
                mode = byte === 0x5b || byte === 0x7b ? "json" : "sse";
                return true;
            }
        }
        return false;
    };

    return {
        push(chunk) {
            const out: IrStreamEvent[] = [];
            if (mode === null) {
                pending.push(chunk);
                if (!sniff()) return out;
                const buffered = pending;
                pending = [];
                for (const b of buffered) feed(b, out);
                return out;
            }
            feed(chunk, out);
            return out;
        },
        end() {
            const out: IrStreamEvent[] = [];
            if (mode === "sse") {
                for (const m of sse.end()) {
                    try {
                        handle(JSON.parse(m.data), out);
                    } catch {
                        // ignore
                    }
                }
            } else if (mode === "json") {
                for (const value of json.end()) handle(value, out);
            }
            finish(out);
            return out;
        }
    };
}

// ---------------------------------------------------------------------------
// Client adapter

function renderFinishReason(reason: IrStopReason): string {
    switch (reason) {
        case "max_tokens":
            return "MAX_TOKENS";
        case "content_filter":
        case "refusal":
            return "SAFETY";
        default:
            return "STOP";
    }
}

export function renderGeminiUsage(usage: IrUsage): Record<string, number> {
    const prompt =
        usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
    return {
        promptTokenCount: prompt,
        candidatesTokenCount: Math.max(
            0,
            usage.outputTokens - usage.reasoningTokens
        ),
        ...(usage.reasoningTokens > 0
            ? { thoughtsTokenCount: usage.reasoningTokens }
            : {}),
        totalTokenCount: prompt + usage.outputTokens,
        ...(usage.cacheReadTokens > 0
            ? { cachedContentTokenCount: usage.cacheReadTokens }
            : {})
    };
}

function renderFunctionCallPart(
    id: string,
    name: string,
    args: Record<string, unknown>
): Record<string, unknown> {
    const { base, signature } = decodeToolId(id);
    return {
        functionCall: { id: base, name, args },
        ...(signature ? { thoughtSignature: signature } : {})
    };
}

function renderResponsePart(block: IrBlock): Record<string, unknown> | null {
    switch (block.type) {
        case "text":
            return { text: block.text };
        case "thinking": {
            const signature = geminiSignatureOf(block.signature);
            return {
                text: block.text,
                thought: true,
                ...(signature ? { thoughtSignature: signature } : {})
            };
        }
        case "tool_use":
            return renderFunctionCallPart(block.id, block.name, block.input);
        default:
            return null;
    }
}

function createGeminiStreamEncoder(ctx: ResponseContext): StreamEncoder {
    const sseMode = /[?&]alt=sse(&|$)/.test(ctx.clientPath);
    let responseId = randomId("resp_");
    let first = true;
    const tools = new Map<number, { id: string; name: string; json: string }>();
    const signatures = new Map<number, string>();

    const frame = (payload: Record<string, unknown>): string => {
        const json = JSON.stringify(payload);
        if (sseMode) return `data: ${json}\r\n\r\n`;
        const prefix = first ? "[" : ",\r\n";
        first = false;
        return prefix + json;
    };
    const chunk = (
        parts: Record<string, unknown>[],
        extra: Record<string, unknown> = {},
        top: Record<string, unknown> = {}
    ) =>
        frame({
            candidates: [
                { content: { role: "model", parts }, index: 0, ...extra }
            ],
            ...top,
            modelVersion: ctx.requestedModel,
            responseId
        });

    return {
        contentType: sseMode ? "text/event-stream" : "application/json",
        encode(event) {
            switch (event.type) {
                case "start":
                    if (event.id) responseId = event.id;
                    return "";
                case "block_start":
                    if (event.block.type === "tool_use") {
                        tools.set(event.index, {
                            id: event.block.id,
                            name: event.block.name,
                            json: ""
                        });
                    }
                    return "";
                case "block_delta":
                    switch (event.delta.type) {
                        case "text":
                            return event.delta.text
                                ? chunk([{ text: event.delta.text }])
                                : "";
                        case "thinking":
                            return event.delta.text
                                ? chunk([
                                      { text: event.delta.text, thought: true }
                                  ])
                                : "";
                        case "signature":
                            signatures.set(
                                event.index,
                                (signatures.get(event.index) ?? "") +
                                    event.delta.signature
                            );
                            return "";
                        case "tool_input": {
                            const tool = tools.get(event.index);
                            if (tool) tool.json += event.delta.partialJson;
                            return "";
                        }
                    }
                    return "";
                case "block_stop": {
                    const tool = tools.get(event.index);
                    if (tool) {
                        tools.delete(event.index);
                        return chunk([
                            renderFunctionCallPart(
                                tool.id,
                                tool.name,
                                parseToolArguments(tool.json)
                            )
                        ]);
                    }
                    const signature = geminiSignatureOf(
                        signatures.get(event.index)
                    );
                    signatures.delete(event.index);
                    if (signature) {
                        return chunk([
                            {
                                text: "",
                                thought: true,
                                thoughtSignature: signature
                            }
                        ]);
                    }
                    return "";
                }
                case "finish":
                    return chunk(
                        [{ text: "" }],
                        { finishReason: renderFinishReason(event.stopReason) },
                        {
                            usageMetadata: renderGeminiUsage({
                                ...emptyIrUsage(),
                                ...event.usage
                            })
                        }
                    );
                case "error":
                    return frame({
                        error: {
                            code: event.status ?? 500,
                            message: event.message,
                            status: "INTERNAL"
                        }
                    });
                case "end":
                    if (sseMode) return "";
                    return first ? "[]" : "]";
                case "usage":
                    return "";
            }
        }
    };
}

export const geminiClient: ClientAdapter = {
    parseRequest: ({ body, params, path }) =>
        parseGeminiRequest(body, params, path),
    renderResponse(response, ctx) {
        const parts = response.content
            .map(renderResponsePart)
            .filter((p): p is Record<string, unknown> => p != null);
        return {
            candidates: [
                {
                    content: { role: "model", parts },
                    finishReason: renderFinishReason(response.stopReason),
                    index: 0
                }
            ],
            usageMetadata: renderGeminiUsage(response.usage),
            modelVersion: ctx.requestedModel,
            responseId: response.id
        };
    },
    createStreamEncoder: createGeminiStreamEncoder
};
