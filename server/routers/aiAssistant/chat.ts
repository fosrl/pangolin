import { createHmac } from "crypto";
import { Request, Response, NextFunction } from "express";
import createHttpError from "http-errors";
import { z } from "zod";
import { fromError } from "zod-validation-error";
import {
    convertToModelMessages,
    generateId,
    pipeUIMessageStreamToResponse,
    stepCountIs,
    streamText,
    tool,
    toUIMessageStream,
    validateUIMessages,
    type ModelMessage,
    type ToolSet,
    type UIMessage
} from "ai";
import { and, eq } from "drizzle-orm";
import { db, userOrgs } from "@server/db";
import { build } from "@server/build";
import config from "@server/lib/config";
import HttpCode from "@server/types/HttpCode";
import logger from "@server/logger";
import { getAiAssistantConfig } from "@server/lib/aiAssistant/settings";
import { loadAssistantExtras } from "#dynamic/lib/aiAssistant/extras";
import { getAiAssistantModel } from "@server/lib/aiAssistant/model";
import { connectMcp } from "@server/lib/aiAssistant/mcpClient";
import {
    connectPangolinTools,
    toolChanges
} from "@server/lib/aiAssistant/pangolinTools";
import { getAiAssistantSystemPrompt } from "@server/lib/aiAssistant/prompt";
import { needsApproval } from "@server/lib/aiAssistant/approvals";
import { pruneOldToolResults } from "@server/lib/aiAssistant/history";
import { listUserAdminOrgIds } from "@server/mcp/oauth/adminOrgs";
import {
    isDashboardPath,
    OPEN_PAGE_TOOL
} from "@app/lib/aiAssistantNavigation";

// keep in sync with src/components/SidebarAskAiButton.tsx
export const AI_ASSISTANT_MAX_MESSAGES = 40;
export const AI_ASSISTANT_MAX_MESSAGE_CHARS = 4_000;

/** docs tools left out (list_pages keeps the list short) */
const DOCS_EXCLUDED_TOOLS = ["list_pages"] as const;

const bodySchema = z.object({
    // the conversation as the browser has it (UI messages, tool calls and
    // approvals included); checked with validateUIMessages below
    messages: z.array(z.unknown()).min(1).max(AI_ASSISTANT_MAX_MESSAGES),
    // dashboard page the user is on, e.g. /my-org/settings/sites
    path: z.string().max(500).optional(),
    // the org the user is in, and one id per conversation (analytics)
    orgId: z.string().max(64).optional(),
    threadId: z.string().max(64).optional(),
    // the user chose to allow all changes without asking (only honoured
    // with ai_assistant.approvals: user_choice)
    autoApprove: z.boolean().optional()
});

/** the org, if the user really is a member of it */
async function memberOrgId(userId: string, orgId: string | undefined) {
    if (!orgId) return null;
    const [row] = await db
        .select({ orgId: userOrgs.orgId })
        .from(userOrgs)
        .where(and(eq(userOrgs.userId, userId), eq(userOrgs.orgId, orgId)))
        .limit(1);
    return row?.orgId ?? null;
}

function textOf(message: UIMessage): string {
    return message.parts
        .map((p) => (p.type === "text" ? p.text : ""))
        .join("")
        .trim();
}

/**
 * Opens a page in the user's dashboard. It has no execute: the panel runs it
 * in the browser (after checking the path is one of the user's admin orgs)
 * and sends back what it opened.
 */
const openDashboardPage = tool({
    description:
        "Open a page of this dashboard in the user's browser. Only when the user asks to go somewhere or to be shown something, never on your own after a change (the chat shows an Open button for each change). Never mid-task, at most once per answer, and say which page you opened.",
    inputSchema: z.object({
        path: z
            .string()
            .refine(isDashboardPath, {
                message:
                    'A path on this dashboard starting with "/", e.g. "/my-org/settings/sites"; no host, "..", or fragment.'
            })
            .describe(
                'The page\'s path on this dashboard, e.g. "/my-org/settings/sites" (the path part of a dashboard link from a tool result).'
            )
    })
});

/** signs approval requests, so the browser can't approve a call it made up */
function approvalSecret(): Buffer {
    return createHmac("sha256", config.getRawConfig().server.secret!)
        .update("ai-assistant-tool-approval")
        .digest();
}

/** adds the dashboard page to the newest user message, for the model only */
function addDashboardContext(
    messages: ModelMessage[],
    context: { path?: string; orgId: string | null }
) {
    if (!context.path && !context.orgId) return;
    const last = messages.findLast((m) => m.role === "user");
    if (!last) return;
    const prefix = `[Dashboard Context: ${JSON.stringify(context)}]\n\n`;
    if (typeof last.content === "string") {
        last.content = prefix + last.content;
    } else {
        last.content = [{ type: "text", text: prefix }, ...last.content];
    }
}

/**
 * POST /ai-assistant/chat: "Ask Pangolin AI" in the dashboard sidebar.
 * Streams an answer from the configured model, which can search the docs
 * and, through this server's MCP endpoint, see and change the user's setup
 * in the orgs where they're admin. Only org admins can use it.
 */
export async function aiAssistantChat(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    const cfg = getAiAssistantConfig();
    if (!cfg) {
        return next(
            createHttpError(
                HttpCode.NOT_FOUND,
                "The AI assistant is not available"
            )
        );
    }

    const user = req.user!;
    const adminOrgIds = await listUserAdminOrgIds(user.userId);
    if (adminOrgIds.length === 0) {
        return next(
            createHttpError(
                HttpCode.FORBIDDEN,
                "The AI assistant is available to organization admins"
            )
        );
    }

    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                fromError(parsed.error).toString()
            )
        );
    }
    const { path } = parsed.data;

    let uiMessages: UIMessage[];
    try {
        uiMessages = await validateUIMessages({
            messages: parsed.data.messages
        });
    } catch (e) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                `Invalid messages: ${(e as Error).message}`
            )
        );
    }
    for (const m of uiMessages) {
        if (m.role === "system") {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "System messages aren't allowed"
                )
            );
        }
        if (
            m.role === "user" &&
            textOf(m).length > AI_ASSISTANT_MAX_MESSAGE_CHARS
        ) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    `Messages can be at most ${AI_ASSISTANT_MAX_MESSAGE_CHARS} characters`
                )
            );
        }
    }

    // a new question, or the user answering an approval request
    const last = uiMessages.at(-1)!;
    const question =
        last.role === "user"
            ? { id: last.id ?? null, text: textOf(last) }
            : null;
    if (question && !question.text) {
        return next(
            createHttpError(HttpCode.BAD_REQUEST, "The message is empty")
        );
    }

    let model;
    try {
        model = getAiAssistantModel(cfg);
    } catch (e) {
        logger.error(`AI assistant: invalid model configuration: ${e}`);
        return next(
            createHttpError(
                HttpCode.SERVICE_UNAVAILABLE,
                "The AI assistant is not available"
            )
        );
    }

    const orgId = await memberOrgId(user.userId, parsed.data.orgId).catch(
        () => null
    );

    const empty = {
        tools: {} as ToolSet,
        instructions: undefined,
        close: async () => {}
    };
    const [pangolin, docs, extras] = await Promise.all([
        connectPangolinTools(user.userId, {
            readOnly: cfg.read_only,
            // orgs' security policies are checked against this session
            sessionId: req.session?.sessionId ?? null
        }),
        cfg.docs_tools
            ? connectMcp(cfg.docs_mcp_url, { excluded: DOCS_EXCLUDED_TOOLS })
            : Promise.resolve(empty),
        loadAssistantExtras({
            userId: user.userId,
            userEmail: user.email ?? null,
            orgId,
            path,
            threadId: parsed.data.threadId ?? null,
            question
        })
    ]);
    const docsAvailable = Object.keys(docs.tools).length > 0;

    // the docs' own connection wins over the same tools passed through MCP
    const tools: ToolSet = {
        ...(pangolin?.tools ?? {}),
        ...docs.tools,
        ...extras.tools,
        [OPEN_PAGE_TOOL]: openDashboardPage
    };
    for (const name of extras.removeTools) delete tools[name];

    // the server's setting, or (where the server leaves it to users) the
    // user's own choice to allow all changes
    // (nothing to approve when the assistant is read-only)
    const requireApproval =
        !cfg.read_only &&
        needsApproval(cfg.approvals, parsed.data.autoApprove === true);

    let closed = false;
    const close = async () => {
        if (closed) return;
        closed = true;
        await Promise.all([pangolin?.close(), docs.close(), extras.close()]);
    };

    // stop generating (and paying for tokens) when the user closes the chat
    const abort = new AbortController();
    res.on("close", () => {
        if (!res.writableFinished) abort.abort();
        void close();
    });

    try {
        let messages = await convertToModelMessages(uiMessages, {
            tools,
            ignoreIncompleteToolCalls: true
        });
        // tool results from the last few questions stay; older ones go
        messages = pruneOldToolResults(messages);
        addDashboardContext(messages, { path, orgId });

        const result = streamText({
            model,
            stopWhen: stepCountIs(cfg.max_steps),
            tools,
            toolChoice: "auto",
            toolApproval: ({ toolCall }) =>
                requireApproval && toolChanges(toolCall.toolName)
                    ? "user-approval"
                    : "not-applicable",
            experimental_toolApprovalSecret: approvalSecret(),
            instructions: {
                role: "system",
                content: getAiAssistantSystemPrompt({
                    cloud: build === "saas",
                    docs: {
                        available: docsAvailable,
                        instructions: docs.instructions
                    },
                    pangolin: {
                        available: !!pangolin?.available,
                        instructions: pangolin?.instructions
                    },
                    requireApproval,
                    readOnly: cfg.read_only,
                    dashboardUrl: config
                        .getRawConfig()
                        .app.dashboard_url?.replace(/\/+$/, ""),
                    extra: extras.prompt
                }),
                // the system prompt is identical across requests
                providerOptions: {
                    anthropic: { cacheControl: { type: "ephemeral" } }
                }
            },
            messages,
            abortSignal: abort.signal,
            onFinish: close,
            onAbort: close,
            onError({ error }) {
                logger.error(`AI assistant: ${error}`);
                void close();
            }
        });

        pipeUIMessageStreamToResponse({
            response: res,
            stream: toUIMessageStream({
                stream: result.stream,
                // continues the answer an approval paused, or starts a new
                // one with an id the browser can vote on
                originalMessages: uiMessages,
                generateMessageId: generateId,
                onEnd({ responseMessage }) {
                    extras.onAnswer(responseMessage);
                },
                onError: () => "The assistant hit an error. Please try again."
            })
        });
    } catch (e) {
        logger.error(`AI assistant: ${e}`);
        await close();
        if (!res.headersSent) {
            return next(
                createHttpError(
                    HttpCode.INTERNAL_SERVER_ERROR,
                    "The assistant hit an error. Please try again."
                )
            );
        }
        res.end();
    }
}
