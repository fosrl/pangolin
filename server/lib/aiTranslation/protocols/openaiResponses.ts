import type {
    IrBlock,
    IrDocumentBlock,
    IrImageBlock,
    IrImageSource,
    IrMessage,
    IrRequest,
    IrResponse,
    IrStopReason,
    IrStreamEvent,
    IrTextBlock,
    IrTool,
    IrToolChoice,
    IrToolResultBlock,
    IrUsage
} from "@server/lib/aiTranslation/ir";
import { emptyIrUsage } from "@server/lib/aiTranslation/ir";
import {
    looksLikeOpenAiReasoningModel,
    supportsReasoning,
    openAiReasoningEffort
} from "@server/lib/aiTranslation/modelFamily";
import { SseParser, sseFrame } from "@server/lib/aiTranslation/sse";
import {
    TranslationError,
    type ClientAdapter,
    type RenderedRequest,
    type ResponseContext,
    type StreamDecoder,
    type StreamEncoder,
    type UpstreamAdapter
} from "@server/lib/aiTranslation/types";
import {
    asNumber,
    asString,
    budgetToEffort,
    imageSourceFromUrl,
    imageSourceToUrl,
    isRecord,
    effortUpToHigh,
    noteParam,
    noteUnknownKeys,
    nowSeconds,
    parseToolArguments,
    randomId,
    stringifyToolArguments,
    upstreamToolId
} from "@server/lib/aiTranslation/util";

// OpenAI Responses API (`POST /v1/responses`). Stateless use only: the
// gateway keeps no conversation state across providers, so requests that
// point at stored state (`previous_response_id`, `conversation`) are refused.

const KNOWN_REQUEST_KEYS = new Set([
    "input",
    "instructions",
    "tools",
    "tool_choice",
    "parallel_tool_calls",
    "max_output_tokens",
    "temperature",
    "top_p",
    "reasoning",
    "text",
    "user",
    "safety_identifier",
    "background",
    // Handled before this check (rejected when set).
    "previous_response_id",
    "conversation",
    // Accepted and ignored: no effect on what the model is asked.
    "metadata",
    "store",
    "service_tier",
    "include",
    "truncation",
    "prompt_cache_key",
    "prompt_cache_retention",
    "stream_options"
]);

type IrPart = IrTextBlock | IrImageBlock | IrDocumentBlock;

// ---------------------------------------------------------------------------
// Parsing (client side)

function documentSource(data: string): IrImageSource {
    return imageSourceFromUrl(
        data.startsWith("data:") ? data : `data:application/pdf;base64,${data}`
    );
}

function parsePart(part: unknown, ignored: string[]): IrPart | null {
    if (typeof part === "string") return { type: "text", text: part };
    if (!isRecord(part)) return null;
    switch (part.type) {
        case "input_text":
        case "output_text":
        case "text":
            return { type: "text", text: asString(part.text) ?? "" };
        case "refusal":
            return { type: "text", text: asString(part.refusal) ?? "" };
        case "input_image": {
            const url = isRecord(part.image_url)
                ? asString(part.image_url.url)
                : asString(part.image_url);
            if (url) return { type: "image", source: imageSourceFromUrl(url) };
            noteParam(ignored, "input.input_image.file_id");
            return null;
        }
        case "input_file": {
            const filename = asString(part.filename);
            const data = asString(part.file_data);
            if (data) {
                return {
                    type: "document",
                    source: documentSource(data),
                    ...(filename ? { filename } : {})
                };
            }
            const url = asString(part.file_url);
            if (url) {
                return {
                    type: "document",
                    source: { kind: "url", url },
                    ...(filename ? { filename } : {})
                };
            }
            noteParam(ignored, "input.input_file.file_id");
            return null;
        }
        default:
            noteParam(ignored, `input.content.${String(part.type)}`);
            return null;
    }
}

function parseParts(content: unknown, ignored: string[]): IrPart[] {
    if (typeof content === "string") {
        return content ? [{ type: "text", text: content }] : [];
    }
    if (!Array.isArray(content)) return [];
    const out: IrPart[] = [];
    for (const part of content) {
        const parsed = parsePart(part, ignored);
        if (parsed) out.push(parsed);
    }
    return out;
}

function pushMessage(
    messages: IrMessage[],
    role: "user" | "assistant",
    blocks: IrBlock[]
) {
    if (blocks.length === 0) return;
    const last = messages[messages.length - 1];
    if (last && last.role === role) {
        last.content.push(...blocks);
    } else {
        messages.push({ role, content: blocks });
    }
}

/** Reasoning item -> its readable text (summaries, else raw reasoning). */
function reasoningText(item: Record<string, unknown>): string {
    const collect = (list: unknown, type: string) =>
        Array.isArray(list)
            ? list
                  .filter((p) => isRecord(p) && p.type === type)
                  .map((p) => asString((p as any).text) ?? "")
                  .filter((t) => t)
            : [];
    const summary = collect(item.summary, "summary_text");
    if (summary.length > 0) return summary.join("\n\n");
    return collect(item.content, "reasoning_text").join("\n\n");
}

function parseToolChoice(
    raw: unknown,
    ignored: string[]
): IrToolChoice | undefined {
    if (raw == null) return undefined;
    if (raw === "auto") return { type: "auto" };
    if (raw === "none") return { type: "none" };
    if (raw === "required") return { type: "required" };
    if (isRecord(raw) && raw.type === "function") {
        const name = asString(raw.name);
        if (name) return { type: "tool", name };
    }
    noteParam(ignored, "tool_choice");
    return undefined;
}

export function parseOpenAiResponsesRequest(body: any): IrRequest {
    if (!isRecord(body)) {
        throw new TranslationError("Request body must be a JSON object");
    }
    if (body.previous_response_id != null) {
        throw new TranslationError(
            "'previous_response_id' is not supported by this gateway: it keeps no conversation state. Send the full conversation in 'input' instead."
        );
    }
    if (body.conversation != null) {
        throw new TranslationError(
            "'conversation' is not supported by this gateway: it keeps no conversation state. Send the full conversation in 'input' instead."
        );
    }
    if (typeof body.input !== "string" && !Array.isArray(body.input)) {
        throw new TranslationError(
            "'input' is required and must be a string or an array of items"
        );
    }
    const ignored: string[] = [];
    noteUnknownKeys(body, KNOWN_REQUEST_KEYS, ignored);
    if (body.background === true) noteParam(ignored, "background");

    const system: IrTextBlock[] = [];
    const instructions = asString(body.instructions);
    if (instructions) system.push({ type: "text", text: instructions });

    const messages: IrMessage[] = [];
    // call_id -> function name, so tool results can carry the name.
    const toolNames = new Map<string, string>();

    const items: unknown[] =
        typeof body.input === "string"
            ? [{ role: "user", content: body.input }]
            : body.input;

    for (const item of items) {
        if (!isRecord(item)) continue;
        const type =
            item.type === undefined && item.role !== undefined
                ? "message"
                : item.type;
        switch (type) {
            case "message":
                switch (item.role) {
                    case "system":
                    case "developer":
                        for (const part of parseParts(item.content, ignored)) {
                            if (part.type === "text" && part.text) {
                                system.push(part);
                            }
                        }
                        break;
                    case "assistant":
                        pushMessage(
                            messages,
                            "assistant",
                            parseParts(item.content, ignored)
                        );
                        break;
                    default:
                        pushMessage(
                            messages,
                            "user",
                            parseParts(item.content, ignored)
                        );
                }
                break;
            case "function_call": {
                const id =
                    asString(item.call_id) ??
                    asString(item.id) ??
                    randomId("call_");
                const name = asString(item.name) ?? "tool";
                toolNames.set(id, name);
                pushMessage(messages, "assistant", [
                    {
                        type: "tool_use",
                        id,
                        name,
                        input: parseToolArguments(item.arguments)
                    }
                ]);
                break;
            }
            case "function_call_output": {
                const id = asString(item.call_id) ?? "";
                const result: IrToolResultBlock = {
                    type: "tool_result",
                    toolUseId: id,
                    name: toolNames.get(id),
                    content: parseParts(item.output, ignored)
                };
                pushMessage(messages, "user", [result]);
                break;
            }
            case "reasoning": {
                // encrypted_content only means something to OpenAI; dropped.
                const text = reasoningText(item);
                if (text) {
                    pushMessage(messages, "assistant", [
                        { type: "thinking", text }
                    ]);
                }
                break;
            }
            default:
                noteParam(ignored, `input.${String(type)}`);
        }
    }

    const tools: IrTool[] = [];
    if (Array.isArray(body.tools)) {
        for (const t of body.tools) {
            if (!isRecord(t)) continue;
            if (t.type !== "function") {
                noteParam(ignored, `tools.${String(t.type)}`);
                continue;
            }
            tools.push({
                name: asString(t.name) ?? "tool",
                description: asString(t.description),
                inputSchema: isRecord(t.parameters)
                    ? t.parameters
                    : { type: "object", properties: {} }
            });
        }
    }

    let responseFormat: IrRequest["responseFormat"];
    const format = isRecord(body.text) ? body.text.format : undefined;
    if (isRecord(format)) {
        if (format.type === "json_object") {
            responseFormat = { type: "json_object" };
        } else if (format.type === "json_schema") {
            responseFormat = {
                type: "json_schema",
                name: asString(format.name) ?? "response",
                description: asString(format.description),
                schema: isRecord(format.schema) ? format.schema : {},
                strict: format.strict === true ? true : undefined
            };
        } else if (format.type === "text") {
            responseFormat = { type: "text" };
        }
    }

    let reasoning: IrRequest["reasoning"];
    const effort = isRecord(body.reasoning)
        ? asString(body.reasoning.effort)
        : undefined;
    if (effort === "none") {
        reasoning = { enabled: false };
    } else if (
        effort === "minimal" ||
        effort === "low" ||
        effort === "medium" ||
        effort === "high" ||
        effort === "xhigh"
    ) {
        reasoning = { enabled: true, effort };
    }

    return {
        model: asString(body.model) ?? "",
        system,
        messages,
        tools: tools.length > 0 ? tools : undefined,
        toolChoice: parseToolChoice(body.tool_choice, ignored),
        parallelToolCalls:
            typeof body.parallel_tool_calls === "boolean"
                ? body.parallel_tool_calls
                : undefined,
        maxTokens: asNumber(body.max_output_tokens),
        temperature: asNumber(body.temperature),
        topP: asNumber(body.top_p),
        responseFormat,
        reasoning,
        stream: body.stream === true,
        user: asString(body.safety_identifier) ?? asString(body.user),
        ignoredParams: ignored
    };
}

// ---------------------------------------------------------------------------
// Rendering (provider side)

function defaultFilename(source: IrImageSource): string {
    if (source.kind === "base64" && source.mediaType === "application/pdf") {
        return "document.pdf";
    }
    return "document";
}

function renderInputPart(block: IrPart): Record<string, unknown> {
    switch (block.type) {
        case "text":
            return { type: "input_text", text: block.text };
        case "image":
            return {
                type: "input_image",
                image_url: imageSourceToUrl(block.source),
                detail: "auto"
            };
        case "document":
            if (block.source.kind === "url") {
                return { type: "input_file", file_url: block.source.url };
            }
            return {
                type: "input_file",
                filename: block.filename ?? defaultFilename(block.source),
                file_data: imageSourceToUrl(block.source)
            };
    }
}

function renderToolOutput(block: IrToolResultBlock): unknown {
    if (block.content.every((c) => c.type === "text")) {
        const text = block.content
            .map((c) => (c as IrTextBlock).text)
            .join("\n");
        return block.isError ? `Error: ${text}` : text;
    }
    const parts = block.content.map(renderInputPart);
    return block.isError
        ? [{ type: "input_text", text: "Error:" }, ...parts]
        : parts;
}

function renderInput(ir: IrRequest): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    for (const message of ir.messages) {
        if (message.role === "user") {
            let pending: IrPart[] = [];
            const flush = () => {
                if (pending.length === 0) return;
                out.push({
                    type: "message",
                    role: "user",
                    content: pending.map(renderInputPart)
                });
                pending = [];
            };
            for (const block of message.content) {
                if (block.type === "tool_result") {
                    flush();
                    out.push({
                        type: "function_call_output",
                        call_id: upstreamToolId(block.toolUseId),
                        output: renderToolOutput(block)
                    });
                } else if (
                    block.type === "text" ||
                    block.type === "image" ||
                    block.type === "document"
                ) {
                    pending.push(block);
                }
            }
            flush();
        } else {
            let text: string[] = [];
            const flush = () => {
                if (text.length === 0) return;
                out.push({
                    type: "message",
                    role: "assistant",
                    content: text.map((t) => ({ type: "output_text", text: t }))
                });
                text = [];
            };
            for (const block of message.content) {
                if (block.type === "text") {
                    if (block.text) text.push(block.text);
                } else if (block.type === "tool_use") {
                    flush();
                    out.push({
                        type: "function_call",
                        call_id: upstreamToolId(block.id),
                        name: block.name,
                        arguments: stringifyToolArguments(block.input)
                    });
                }
                // Thinking from history has no encrypted_content to send
                // back, and OpenAI won't accept foreign reasoning: dropped.
            }
            flush();
        }
    }
    return out;
}

function renderToolChoice(choice: IrToolChoice | undefined): unknown {
    switch (choice?.type) {
        case "auto":
            return "auto";
        case "none":
            return "none";
        case "required":
            return "required";
        case "tool":
            return { type: "function", name: choice.name };
        default:
            return undefined;
    }
}

export function renderOpenAiResponsesBody(
    ir: IrRequest,
    upstreamModel: string,
    dropped: string[],
    // Whether the model accepts `reasoning` (others reject it); defaults to
    // a guess from the model id.
    reasoningSupported: boolean = looksLikeOpenAiReasoningModel(upstreamModel)
): Record<string, unknown> {
    const body: Record<string, unknown> = {
        model: upstreamModel,
        input: renderInput(ir),
        // The gateway is stateless; don't leave conversations on OpenAI.
        store: false
    };
    if (ir.system.length > 0) {
        body.instructions = ir.system.map((b) => b.text).join("\n\n");
    }
    if (ir.tools && ir.tools.length > 0) {
        body.tools = ir.tools.map((t) => ({
            type: "function",
            name: t.name,
            ...(t.description ? { description: t.description } : {}),
            parameters: t.inputSchema,
            // Responses defaults `strict` to true, which rejects schemas
            // that aren't strict-mode compatible. Other formats aren't strict.
            strict: false
        }));
        const choice = renderToolChoice(ir.toolChoice);
        if (choice !== undefined) body.tool_choice = choice;
        if (ir.parallelToolCalls !== undefined) {
            body.parallel_tool_calls = ir.parallelToolCalls;
        }
    }
    if (ir.maxTokens !== undefined) body.max_output_tokens = ir.maxTokens;
    if (ir.temperature !== undefined) body.temperature = ir.temperature;
    if (ir.topP !== undefined) body.top_p = ir.topP;
    if (ir.topK !== undefined) noteParam(dropped, "top_k");
    if (ir.stop && ir.stop.length > 0) noteParam(dropped, "stop");
    if (ir.seed !== undefined) noteParam(dropped, "seed");
    if (ir.frequencyPenalty !== undefined) {
        noteParam(dropped, "frequency_penalty");
    }
    if (ir.presencePenalty !== undefined) {
        noteParam(dropped, "presence_penalty");
    }
    if (ir.responseFormat?.type === "json_object") {
        body.text = { format: { type: "json_object" } };
    } else if (ir.responseFormat?.type === "json_schema") {
        body.text = {
            format: {
                type: "json_schema",
                name: ir.responseFormat.name.replace(/[^a-zA-Z0-9_-]/g, "_"),
                ...(ir.responseFormat.description
                    ? { description: ir.responseFormat.description }
                    : {}),
                schema: ir.responseFormat.schema,
                ...(ir.responseFormat.strict !== undefined
                    ? { strict: ir.responseFormat.strict }
                    : {})
            }
        };
    }
    if (ir.reasoning?.enabled) {
        if (reasoningSupported) {
            body.reasoning = {
                effort: openAiReasoningEffort(
                    upstreamModel,
                    effortUpToHigh(
                        ir.reasoning.effort ??
                            budgetToEffort(ir.reasoning.budgetTokens)
                    )
                )
            };
        } else {
            noteParam(dropped, "reasoning");
        }
    }
    if (ir.user) body.user = ir.user;
    if (ir.stream) body.stream = true;
    return body;
}

// ---------------------------------------------------------------------------
// Responses (provider side)

function parseUsage(usage: unknown): Partial<IrUsage> {
    if (!isRecord(usage)) return {};
    const input = asNumber(usage.input_tokens) ?? 0;
    const output = asNumber(usage.output_tokens) ?? 0;
    const cached = isRecord(usage.input_tokens_details)
        ? (asNumber(usage.input_tokens_details.cached_tokens) ?? 0)
        : 0;
    const reasoning = isRecord(usage.output_tokens_details)
        ? (asNumber(usage.output_tokens_details.reasoning_tokens) ?? 0)
        : 0;
    return {
        inputTokens: Math.max(0, input - cached),
        outputTokens: output,
        cacheReadTokens: cached,
        cacheWriteTokens: 0,
        reasoningTokens: reasoning
    };
}

function stopReasonFor(
    response: Record<string, unknown>,
    seen: { refusal: boolean; toolUse: boolean }
): IrStopReason {
    if (response.status === "incomplete") {
        const reason = isRecord(response.incomplete_details)
            ? response.incomplete_details.reason
            : undefined;
        if (reason === "max_output_tokens") return "max_tokens";
        if (reason === "content_filter") return "content_filter";
    }
    if (seen.refusal) return "refusal";
    if (seen.toolUse) return "tool_use";
    return "end_turn";
}

function failureMessage(response: Record<string, unknown>): string {
    const error = isRecord(response.error) ? response.error : {};
    return asString(error.message) ?? "Provider response failed";
}

export function parseOpenAiResponsesResponse(body: any): IrResponse {
    if (!isRecord(body)) {
        throw new Error("Provider response is not a JSON object");
    }
    if (body.status === "failed" && isRecord(body.error)) {
        throw new Error(failureMessage(body));
    }
    const content: IrBlock[] = [];
    const seen = { refusal: false, toolUse: false };
    for (const item of Array.isArray(body.output) ? body.output : []) {
        if (!isRecord(item)) continue;
        switch (item.type) {
            case "message":
                for (const part of Array.isArray(item.content)
                    ? item.content
                    : []) {
                    if (!isRecord(part)) continue;
                    if (part.type === "output_text") {
                        const text = asString(part.text);
                        if (text) content.push({ type: "text", text });
                    } else if (part.type === "refusal") {
                        const text = asString(part.refusal);
                        if (text) content.push({ type: "text", text });
                        seen.refusal = true;
                    }
                }
                break;
            case "function_call":
                seen.toolUse = true;
                content.push({
                    type: "tool_use",
                    id:
                        asString(item.call_id) ??
                        asString(item.id) ??
                        randomId("call_"),
                    name: asString(item.name) ?? "tool",
                    input: parseToolArguments(item.arguments)
                });
                break;
            case "reasoning": {
                const text = reasoningText(item);
                if (text) content.push({ type: "thinking", text });
                break;
            }
        }
    }
    return {
        id: asString(body.id) ?? randomId("resp_"),
        model: asString(body.model) ?? "",
        content,
        stopReason: stopReasonFor(body, seen),
        stopSequence: null,
        usage: { ...emptyIrUsage(), ...parseUsage(body.usage) }
    };
}

export function createOpenAiResponsesStreamDecoder(): StreamDecoder {
    const parser = new SseParser();
    let nextIndex = 0;
    // output_index -> open IR block indices of that output item, keyed by
    // content part ("text:<content_index>", "thinking", "tool").
    const open = new Map<number, Map<string, number>>();
    // Tool blocks that have received argument text already.
    const toolHasArgs = new Set<number>();
    const seen = { refusal: false, toolUse: false };
    let started = false;
    let done = false;

    const openBlock = (
        out: IrStreamEvent[],
        outputIndex: number,
        key: string,
        block: Extract<IrStreamEvent, { type: "block_start" }>["block"]
    ): number => {
        let blocks = open.get(outputIndex);
        if (!blocks) {
            blocks = new Map();
            open.set(outputIndex, blocks);
        }
        const existing = blocks.get(key);
        if (existing !== undefined) return existing;
        const index = nextIndex++;
        blocks.set(key, index);
        out.push({ type: "block_start", index, block });
        return index;
    };
    const closeItem = (out: IrStreamEvent[], outputIndex: number) => {
        const blocks = open.get(outputIndex);
        if (!blocks) return;
        for (const index of blocks.values()) {
            out.push({ type: "block_stop", index });
        }
        open.delete(outputIndex);
    };
    const closeAll = (out: IrStreamEvent[]) => {
        for (const outputIndex of [...open.keys()]) closeItem(out, outputIndex);
    };
    const ensureStarted = (out: IrStreamEvent[], response?: unknown) => {
        if (started) return;
        started = true;
        const r = isRecord(response) ? response : {};
        out.push({
            type: "start",
            id: asString(r.id),
            model: asString(r.model)
        });
    };

    const decode = (event: Record<string, unknown>, out: IrStreamEvent[]) => {
        const outputIndex = asNumber(event.output_index) ?? 0;
        switch (event.type) {
            case "response.created":
            case "response.in_progress":
                ensureStarted(out, event.response);
                break;
            case "response.output_item.added": {
                ensureStarted(out);
                const item = isRecord(event.item) ? event.item : {};
                if (item.type === "function_call") {
                    seen.toolUse = true;
                    const index = openBlock(out, outputIndex, "tool", {
                        type: "tool_use",
                        id:
                            asString(item.call_id) ??
                            asString(item.id) ??
                            randomId("call_"),
                        name: asString(item.name) ?? "tool"
                    });
                    const args = asString(item.arguments);
                    if (args) {
                        toolHasArgs.add(index);
                        out.push({
                            type: "block_delta",
                            index,
                            delta: { type: "tool_input", partialJson: args }
                        });
                    }
                }
                // message and reasoning items open their blocks on the
                // first delta, so items without readable content (e.g.
                // encrypted-only reasoning) don't leave empty blocks.
                break;
            }
            case "response.output_text.delta":
            case "response.refusal.delta": {
                ensureStarted(out);
                const text = asString(event.delta);
                if (!text) break;
                if (event.type === "response.refusal.delta") {
                    seen.refusal = true;
                }
                const index = openBlock(
                    out,
                    outputIndex,
                    `text:${asNumber(event.content_index) ?? 0}`,
                    { type: "text" }
                );
                out.push({
                    type: "block_delta",
                    index,
                    delta: { type: "text", text }
                });
                break;
            }
            case "response.reasoning_summary_text.delta":
            case "response.reasoning_text.delta": {
                ensureStarted(out);
                const text = asString(event.delta);
                if (!text) break;
                // Every summary part of a reasoning item goes into one
                // thinking block (see reasoning_summary_part.added).
                const index = openBlock(out, outputIndex, "thinking", {
                    type: "thinking"
                });
                out.push({
                    type: "block_delta",
                    index,
                    delta: { type: "thinking", text }
                });
                break;
            }
            case "response.reasoning_summary_part.added": {
                // Separate a new summary part from the previous one, like
                // the non-streamed parse joins them.
                const summaryIndex = asNumber(event.summary_index) ?? 0;
                const index = open.get(outputIndex)?.get("thinking");
                if (summaryIndex > 0 && index !== undefined) {
                    out.push({
                        type: "block_delta",
                        index,
                        delta: { type: "thinking", text: "\n\n" }
                    });
                }
                break;
            }
            case "response.function_call_arguments.delta": {
                const index = open.get(outputIndex)?.get("tool");
                const delta = asString(event.delta);
                if (index === undefined || !delta) break;
                toolHasArgs.add(index);
                out.push({
                    type: "block_delta",
                    index,
                    delta: { type: "tool_input", partialJson: delta }
                });
                break;
            }
            case "response.function_call_arguments.done":
            case "response.output_item.done": {
                // Providers that skip argument deltas still send the full
                // arguments here.
                const index = open.get(outputIndex)?.get("tool");
                const item = isRecord(event.item) ? event.item : {};
                const args =
                    asString(event.arguments) ?? asString(item.arguments);
                if (index !== undefined && !toolHasArgs.has(index) && args) {
                    toolHasArgs.add(index);
                    out.push({
                        type: "block_delta",
                        index,
                        delta: { type: "tool_input", partialJson: args }
                    });
                }
                if (event.type === "response.output_item.done") {
                    closeItem(out, outputIndex);
                }
                break;
            }
            case "response.completed":
            case "response.incomplete": {
                if (done) break;
                done = true;
                const response = isRecord(event.response) ? event.response : {};
                ensureStarted(out, response);
                closeAll(out);
                out.push({
                    type: "finish",
                    stopReason: stopReasonFor(
                        {
                            ...response,
                            status:
                                event.type === "response.incomplete"
                                    ? "incomplete"
                                    : response.status
                        },
                        seen
                    ),
                    stopSequence: null,
                    usage: parseUsage(response.usage)
                });
                out.push({ type: "end" });
                break;
            }
            case "response.failed": {
                const response = isRecord(event.response) ? event.response : {};
                out.push({ type: "error", message: failureMessage(response) });
                break;
            }
            case "error":
                out.push({
                    type: "error",
                    message:
                        asString(event.message) ??
                        (isRecord(event.error)
                            ? asString(event.error.message)
                            : undefined) ??
                        "Provider stream error"
                });
                break;
        }
    };

    const handle = (messages: { data: string }[]) => {
        const out: IrStreamEvent[] = [];
        for (const m of messages) {
            if (m.data === "[DONE]") continue;
            let parsed: unknown;
            try {
                parsed = JSON.parse(m.data);
            } catch {
                continue;
            }
            if (isRecord(parsed)) decode(parsed, out);
        }
        return out;
    };
    return {
        push: (chunk) => handle(parser.push(chunk)),
        end: () => handle(parser.end())
    };
}

export const openAiResponsesUpstream: UpstreamAdapter = {
    renderRequest(ir, ctx): RenderedRequest {
        const dropped: string[] = [];
        const body = renderOpenAiResponsesBody(
            ir,
            ctx.upstreamModel,
            dropped,
            supportsReasoning(ctx, looksLikeOpenAiReasoningModel)
        );
        return { path: "/v1/responses", body, headers: {}, dropped };
    },
    parseResponse: parseOpenAiResponsesResponse,
    createStreamDecoder: createOpenAiResponsesStreamDecoder
};

// ---------------------------------------------------------------------------
// Client adapter

function renderUsage(usage: IrUsage): Record<string, unknown> {
    const input =
        usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
    return {
        input_tokens: input,
        input_tokens_details: { cached_tokens: usage.cacheReadTokens },
        output_tokens: usage.outputTokens,
        output_tokens_details: { reasoning_tokens: usage.reasoningTokens },
        total_tokens: input + usage.outputTokens
    };
}

function statusFor(reason: IrStopReason | undefined): {
    status: "completed" | "incomplete";
    incomplete_details: { reason: string } | null;
} {
    if (reason === "max_tokens") {
        return {
            status: "incomplete",
            incomplete_details: { reason: "max_output_tokens" }
        };
    }
    if (reason === "content_filter") {
        return {
            status: "incomplete",
            incomplete_details: { reason: "content_filter" }
        };
    }
    return { status: "completed", incomplete_details: null };
}

/** The Response object fields SDKs read, with neutral defaults. */
function baseResponse(
    id: string,
    createdAt: number,
    model: string
): Record<string, unknown> {
    return {
        id,
        object: "response",
        created_at: createdAt,
        status: "in_progress",
        background: false,
        error: null,
        incomplete_details: null,
        instructions: null,
        max_output_tokens: null,
        max_tool_calls: null,
        model,
        output: [],
        parallel_tool_calls: true,
        previous_response_id: null,
        reasoning: { effort: null, summary: null },
        service_tier: "default",
        store: false,
        temperature: null,
        text: { format: { type: "text" } },
        tool_choice: "auto",
        tools: [],
        top_p: null,
        truncation: "disabled",
        usage: null,
        user: null,
        metadata: {}
    };
}

function responseId(id: string | undefined): string {
    return id && id.startsWith("resp_") ? id : randomId("resp_");
}

function outputTextPart(text: string) {
    return { type: "output_text", text, annotations: [] };
}

function renderOutput(content: IrBlock[]): Record<string, unknown>[] {
    const output: Record<string, unknown>[] = [];
    let text: string[] = [];
    const flush = () => {
        if (text.length === 0) return;
        output.push({
            id: randomId("msg_"),
            type: "message",
            status: "completed",
            role: "assistant",
            content: text.map(outputTextPart)
        });
        text = [];
    };
    for (const block of content) {
        switch (block.type) {
            case "text":
                if (block.text) text.push(block.text);
                break;
            case "thinking":
                flush();
                output.push({
                    id: randomId("rs_"),
                    type: "reasoning",
                    summary: block.text
                        ? [{ type: "summary_text", text: block.text }]
                        : []
                });
                break;
            case "tool_use":
                flush();
                output.push({
                    id: randomId("fc_"),
                    type: "function_call",
                    status: "completed",
                    call_id: block.id,
                    name: block.name,
                    arguments: stringifyToolArguments(block.input)
                });
                break;
            // redacted_thinking and media blocks have no Responses output
            // item a client could use.
        }
    }
    flush();
    return output;
}

type EncoderItem = {
    kind: "message" | "reasoning" | "function_call";
    outputIndex: number;
    item: Record<string, unknown>;
    // Text, summary or arguments streamed so far.
    text: string;
};

function createOpenAiResponsesStreamEncoder(
    ctx: ResponseContext
): StreamEncoder {
    let id = randomId("resp_");
    const createdAt = nowSeconds();
    let sequence = 0;
    const output: Record<string, unknown>[] = [];
    // IR block index -> output item being streamed.
    const items = new Map<number, EncoderItem>();
    let stopReason: IrStopReason | undefined;
    let usage: IrUsage = emptyIrUsage();
    let failed = false;

    const frame = (type: string, data: Record<string, unknown>) =>
        sseFrame({ type, sequence_number: sequence++, ...data }, type);

    const snapshot = (status: string): Record<string, unknown> => ({
        ...baseResponse(id, createdAt, ctx.requestedModel),
        status,
        output: output.map((o) => ({ ...o }))
    });

    const startBlock = (
        index: number,
        block: Extract<IrStreamEvent, { type: "block_start" }>["block"]
    ): string => {
        const outputIndex = output.length;
        let entry: EncoderItem;
        switch (block.type) {
            case "text":
                entry = {
                    kind: "message",
                    outputIndex,
                    text: "",
                    item: {
                        id: randomId("msg_"),
                        type: "message",
                        status: "in_progress",
                        role: "assistant",
                        content: []
                    }
                };
                break;
            case "thinking":
                entry = {
                    kind: "reasoning",
                    outputIndex,
                    text: "",
                    item: {
                        id: randomId("rs_"),
                        type: "reasoning",
                        summary: []
                    }
                };
                break;
            case "tool_use":
                entry = {
                    kind: "function_call",
                    outputIndex,
                    text: "",
                    item: {
                        id: randomId("fc_"),
                        type: "function_call",
                        status: "in_progress",
                        call_id: block.id,
                        name: block.name,
                        arguments: ""
                    }
                };
                break;
            default:
                // redacted_thinking: nothing a Responses client can use.
                return "";
        }
        items.set(index, entry);
        output.push(entry.item);
        const itemId = entry.item.id;
        let out = frame("response.output_item.added", {
            output_index: outputIndex,
            item: { ...entry.item }
        });
        if (entry.kind === "message") {
            out += frame("response.content_part.added", {
                item_id: itemId,
                output_index: outputIndex,
                content_index: 0,
                part: outputTextPart("")
            });
        } else if (entry.kind === "reasoning") {
            out += frame("response.reasoning_summary_part.added", {
                item_id: itemId,
                output_index: outputIndex,
                summary_index: 0,
                part: { type: "summary_text", text: "" }
            });
        }
        return out;
    };

    const deltaBlock = (
        index: number,
        delta: Extract<IrStreamEvent, { type: "block_delta" }>["delta"]
    ): string => {
        const entry = items.get(index);
        if (!entry) return "";
        const base = {
            item_id: entry.item.id,
            output_index: entry.outputIndex
        };
        if (entry.kind === "message" && delta.type === "text") {
            entry.text += delta.text;
            return frame("response.output_text.delta", {
                ...base,
                content_index: 0,
                delta: delta.text,
                logprobs: []
            });
        }
        if (entry.kind === "reasoning" && delta.type === "thinking") {
            entry.text += delta.text;
            return frame("response.reasoning_summary_text.delta", {
                ...base,
                summary_index: 0,
                delta: delta.text
            });
        }
        if (entry.kind === "function_call" && delta.type === "tool_input") {
            entry.text += delta.partialJson;
            return frame("response.function_call_arguments.delta", {
                ...base,
                delta: delta.partialJson
            });
        }
        return "";
    };

    const stopBlock = (index: number): string => {
        const entry = items.get(index);
        if (!entry) return "";
        items.delete(index);
        const base = {
            item_id: entry.item.id,
            output_index: entry.outputIndex
        };
        let out = "";
        if (entry.kind === "message") {
            const part = outputTextPart(entry.text);
            out += frame("response.output_text.done", {
                ...base,
                content_index: 0,
                text: entry.text,
                logprobs: []
            });
            out += frame("response.content_part.done", {
                ...base,
                content_index: 0,
                part
            });
            entry.item.content = [part];
            entry.item.status = "completed";
        } else if (entry.kind === "reasoning") {
            const part = { type: "summary_text", text: entry.text };
            out += frame("response.reasoning_summary_text.done", {
                ...base,
                summary_index: 0,
                text: entry.text
            });
            out += frame("response.reasoning_summary_part.done", {
                ...base,
                summary_index: 0,
                part
            });
            entry.item.summary = [part];
        } else {
            out += frame("response.function_call_arguments.done", {
                ...base,
                name: entry.item.name,
                arguments: entry.text
            });
            entry.item.arguments = entry.text;
            entry.item.status = "completed";
        }
        out += frame("response.output_item.done", {
            output_index: entry.outputIndex,
            item: { ...entry.item }
        });
        return out;
    };

    return {
        contentType: "text/event-stream",
        encode(event) {
            switch (event.type) {
                case "start": {
                    if (event.id?.startsWith("resp_")) id = event.id;
                    const response = snapshot("in_progress");
                    return (
                        frame("response.created", { response }) +
                        frame("response.in_progress", { response })
                    );
                }
                case "block_start":
                    return startBlock(event.index, event.block);
                case "block_delta":
                    return deltaBlock(event.index, event.delta);
                case "block_stop":
                    return stopBlock(event.index);
                case "finish":
                    stopReason = event.stopReason;
                    usage = { ...emptyIrUsage(), ...event.usage };
                    return "";
                case "end": {
                    if (failed) return "";
                    const { status, incomplete_details } =
                        statusFor(stopReason);
                    return frame(
                        status === "completed"
                            ? "response.completed"
                            : "response.incomplete",
                        {
                            response: {
                                ...snapshot(status),
                                incomplete_details,
                                usage: renderUsage(usage)
                            }
                        }
                    );
                }
                case "error": {
                    if (failed) return "";
                    failed = true;
                    return (
                        frame("error", {
                            code: "server_error",
                            message: event.message,
                            param: null
                        }) +
                        frame("response.failed", {
                            response: {
                                ...snapshot("failed"),
                                error: {
                                    code: "server_error",
                                    message: event.message
                                }
                            }
                        })
                    );
                }
                case "usage":
                    return "";
            }
        }
    };
}

export const openAiResponsesClient: ClientAdapter = {
    parseRequest: ({ body }) => parseOpenAiResponsesRequest(body),
    renderResponse(response, ctx) {
        const { status, incomplete_details } = statusFor(response.stopReason);
        return {
            ...baseResponse(
                responseId(response.id),
                nowSeconds(),
                ctx.requestedModel
            ),
            status,
            incomplete_details,
            output: renderOutput(response.content),
            usage: renderUsage(response.usage)
        };
    },
    createStreamEncoder: createOpenAiResponsesStreamEncoder
};
