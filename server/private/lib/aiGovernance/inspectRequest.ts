/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

// Runs guardrails over the body of an AI gateway request. olm has to guess at
// what is in a request; here the protocol is known and the body is parsed, so
// the parts a redaction would corrupt (ids, signatures, file data) can be
// told apart from the text.

import type { AiCapability } from "@server/lib/aiCapabilities";
import { inspectText, Verdict, type CompiledGuardrails } from "./inspect";
import { Pacer } from "./pacer";

type JsonContainer = Record<string, unknown> | unknown[];

/**
 * Top-level fields with the agent's own prompt and tool schemas. Coding
 * agents put session context there, such as the signed-in user's email
 * address, so checking them would trip on every request of a user with PII
 * rules on. olm leaves them out too.
 */
const HARNESS_FIELDS: Record<AiCapability, readonly string[]> = {
    openai_chat: ["tools", "functions"],
    openai_responses: ["instructions", "tools"],
    anthropic_messages: ["system", "tools"],
    google_raw_predict: ["system", "tools"],
    bedrock_model_invoke: ["system", "tools"],
    bedrock_converse: ["system", "toolConfig"],
    gemini_generate_content: [
        "systemInstruction",
        "system_instruction",
        "tools"
    ],
    google_generate_content: [
        "systemInstruction",
        "system_instruction",
        "tools"
    ],
    v1_models: []
};

/**
 * Protocol fields that are never text: the provider rejects the request when
 * they change.
 */
const OPAQUE_FIELDS = new Set([
    "type",
    "role",
    "id",
    "model",
    "tool_use_id",
    "toolUseId",
    "tool_call_id",
    "call_id",
    "item_id",
    "previous_response_id",
    "signature",
    "encrypted_content",
    "thoughtSignature",
    "thought_signature",
    "media_type",
    "mimeType",
    "mime_type"
]);

/** Fields that hold a file's bytes in base64. */
const FILE_FIELDS = new Set(["data", "bytes", "file_data"]);

/**
 * Fields that hold a tool's own JSON when their value is an object. Field
 * names inside mean whatever the tool wants, so everything is checked.
 */
const FREE_FORM_FIELDS = new Set([
    "input",
    "arguments",
    "args",
    "response",
    "json",
    "metadata"
]);

const NOT_BASE64 = /[^A-Za-z0-9+/_=\r\n-]/;

function isFileData(
    parent: Record<string, unknown>,
    key: string,
    value: string
): boolean {
    if (value.startsWith("data:")) {
        const comma = value.slice(0, 256).indexOf(",");
        return (
            comma !== -1 &&
            value.slice(0, comma).endsWith(";base64") &&
            !NOT_BASE64.test(value.slice(comma + 1))
        );
    }
    // Anthropic text documents use {type: "text", data: "the text"}.
    return (
        FILE_FIELDS.has(key) &&
        parent.type !== "text" &&
        !NOT_BASE64.test(value)
    );
}

/**
 * Whether a value is reasoning signed by the provider (Anthropic thinking
 * blocks, Bedrock reasoningText). It is the model's own output, and the
 * provider rejects it if it was edited.
 */
function isSignedReasoning(key: string, value: object): boolean {
    const block = value as { type?: unknown; signature?: unknown };
    return (
        (block.type === "thinking" || key === "reasoningText") &&
        typeof block.signature === "string" &&
        block.signature !== ""
    );
}

function parseJsonContainer(text: string): JsonContainer | null {
    if (!/^\s*[{[]/.test(text)) return null;
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

type TextSlot = {
    container: Record<string, unknown>;
    key: string;
    text: string;
    /** The parsed text, for tool arguments sent as a JSON string. */
    json: JsonContainer | null;
};

/** Every string to check in a body, with where to write it back. */
function collectText(
    root: JsonContainer,
    harnessFields: readonly string[],
    rootIsFreeForm: boolean
): TextSlot[] {
    const slots: TextSlot[] = [];
    // A stack, not recursion: the body's nesting is up to the client.
    const stack: { node: Record<string, unknown>; freeForm: boolean }[] = [
        {
            node: root as Record<string, unknown>,
            freeForm: rootIsFreeForm
        }
    ];
    for (let entry = stack.pop(); entry; entry = stack.pop()) {
        const { node, freeForm } = entry;
        const isArray = Array.isArray(node);
        for (const key of Object.keys(node)) {
            if (node === root && harnessFields.includes(key)) continue;
            const value = node[key];
            if (typeof value === "string") {
                if (
                    !freeForm &&
                    !isArray &&
                    (OPAQUE_FIELDS.has(key) || isFileData(node, key, value))
                ) {
                    continue;
                }
                slots.push({
                    container: node,
                    key,
                    text: value,
                    json:
                        !freeForm && key === "arguments"
                            ? parseJsonContainer(value)
                            : null
                });
            } else if (typeof value === "object" && value !== null) {
                if (!freeForm && isSignedReasoning(key, value)) continue;
                stack.push({
                    node: value as Record<string, unknown>,
                    freeForm:
                        freeForm ||
                        (!isArray &&
                            !Array.isArray(value) &&
                            FREE_FORM_FIELDS.has(key))
                });
            }
        }
    }
    return slots;
}

const REMINDER_OPEN = "<system-reminder>";
const REMINDER_CLOSE = "</system-reminder>";

/**
 * inspectText, leaving out the <system-reminder> blocks coding agents add to
 * messages with their own session context. An unterminated block is not one.
 */
async function inspectUserText(
    guardrails: CompiledGuardrails,
    text: string,
    verdict: Verdict,
    pacer: Pacer
): Promise<string> {
    let out = "";
    let pos = 0;
    for (;;) {
        const open = text.indexOf(REMINDER_OPEN, pos);
        const close = open === -1 ? -1 : text.indexOf(REMINDER_CLOSE, open);
        if (close === -1) break;
        const end = close + REMINDER_CLOSE.length;
        out += await inspectText(
            guardrails,
            text.slice(pos, open),
            verdict,
            pacer
        );
        out += text.slice(open, end);
        pos = end;
    }
    return (
        out + (await inspectText(guardrails, text.slice(pos), verdict, pacer))
    );
}

async function inspectSlots(
    guardrails: CompiledGuardrails,
    slots: TextSlot[],
    verdict: Verdict,
    pacer: Pacer
): Promise<boolean> {
    let changed = false;
    for (const { container, key, text, json } of slots) {
        let out = text;
        if (json) {
            // Checked value by value, so a redaction leaves valid JSON.
            const inner = collectText(json, [], true);
            if (await inspectSlots(guardrails, inner, verdict, pacer)) {
                out = JSON.stringify(json);
            }
        } else {
            out = await inspectUserText(guardrails, text, verdict, pacer);
        }
        if (out !== text) {
            container[key] = out;
            changed = true;
        }
    }
    return changed;
}

/**
 * Checks what a request sends to the model and redacts matches in the body in
 * place. The body must not be sent when the verdict is blocked.
 */
export async function inspectRequestBody(
    guardrails: CompiledGuardrails,
    capability: AiCapability,
    body: unknown
): Promise<Verdict> {
    const verdict = new Verdict();
    if (typeof body !== "object" || body === null) return verdict;
    const slots = collectText(
        body as JsonContainer,
        HARNESS_FIELDS[capability],
        false
    );
    await inspectSlots(guardrails, slots, verdict, new Pacer());
    return verdict;
}
