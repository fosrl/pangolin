import type { ToolSet, UIMessage } from "ai";

/**
 * Edition-specific parts of the assistant, loaded per chat request. The
 * Community Edition has none; Pangolin Cloud adds the website's tools
 * (pricing), the email support pointer and analytics
 * (server/private/lib/aiAssistant/extras.ts).
 */

export type AssistantRequestInfo = {
    userId: string;
    userEmail: string | null;
    /** the org the user is in, if they're a member */
    orgId: string | null;
    path?: string;
    threadId: string | null;
    /** set when this request asks a new question (not a resumed approval) */
    question: { id: string | null; text: string } | null;
};

export type AssistantExtras = {
    tools: ToolSet;
    /** tools of the other sources to leave out */
    removeTools: string[];
    /** added to the system prompt */
    prompt: string;
    onAnswer: (message: UIMessage) => void;
    close: () => Promise<void>;
};

export async function loadAssistantExtras(
    _info: AssistantRequestInfo
): Promise<AssistantExtras> {
    return {
        tools: {},
        removeTools: [],
        prompt: "",
        onAnswer: () => {},
        close: async () => {}
    };
}
