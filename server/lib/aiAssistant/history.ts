import { pruneMessages, type ModelMessage } from "ai";

/** questions whose tool calls and results the model still sees in full */
export const TOOL_RESULT_TURNS = 3;

/**
 * Drops tool calls and results from before the last few questions: older
 * results are mostly long lists, and the answers built from them stay. Counted
 * in questions, not messages, because one answer can take many tool calls.
 */
export function pruneOldToolResults(
    messages: ModelMessage[],
    turns = TOOL_RESULT_TURNS
): ModelMessage[] {
    let questions = 0;
    let start = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === "user" && ++questions === turns) {
            start = i;
            break;
        }
    }
    const keep = messages.length - start;
    if (keep >= messages.length) return messages;
    return pruneMessages({
        messages,
        toolCalls: `before-last-${keep}-messages`,
        emptyMessages: "remove"
    });
}
