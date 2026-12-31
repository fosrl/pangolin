"use client";

import {
    createContext,
    type SyntheticEvent,
    use,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    useTransition
} from "react";
import { createPortal } from "react-dom";
import { useChat } from "@ai-sdk/react";
import {
    DefaultChatTransport,
    lastAssistantMessageIsCompleteWithApprovalResponses,
    lastAssistantMessageIsCompleteWithToolCalls,
    type UIMessage
} from "ai";
import { suggestionsFor } from "@app/lib/aiAssistantSuggestions";
import {
    deleteChat,
    listChats,
    loadChat,
    loadCurrentChat,
    saveChat,
    setCurrentChat
} from "@app/lib/aiAssistantHistory";
import {
    canOpenDashboardPath,
    dashboardPathOf,
    isReadToolName,
    OPEN_PAGE_TOOL,
    type OpenPageOutput
} from "@app/lib/aiAssistantNavigation";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import {
    ArrowLeft,
    ArrowUp,
    FileText,
    Loader2,
    Mail,
    Maximize2,
    LifeBuoy,
    Minus,
    RotateCcw,
    Search,
    ShieldAlert,
    History,
    Plus,
    Trash2,
    ShieldCheck,
    SquareArrowOutUpRight,
    Sparkles,
    Square,
    ThumbsDown,
    ThumbsUp,
    Wrench,
    X
} from "lucide-react";
import { useTranslations } from "next-intl";
import { v4 as uuidv4 } from "uuid";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { resolveClientApiBaseUrl } from "@app/lib/publicEnv";
import { createApiClient } from "@app/lib/api";
import { cn } from "@app/lib/cn";
import { SidebarEdgeHandle } from "@app/components/SidebarEdgeHandle";
import {
    AI_PANEL_DEFAULT_WIDTH,
    AI_CHANGED_EVENT,
    AI_PANEL_MAX_WIDTH,
    AI_PANEL_MIN_WIDTH,
    clampPanelWidth,
    loadPanelMode,
    loadPanelWidth,
    savePanelMode,
    savePanelWidth,
    type PanelMode
} from "@app/lib/aiAssistantPanel";
import { Button } from "@app/components/ui/button";
import { CheckboxWithLabel } from "@app/components/ui/checkbox";
import { Timestamp } from "@app/components/Timestamp";
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger
} from "@app/components/ui/tooltip";
import { SupportEmailForm } from "@app/components/SupportEmailForm";
import { AiAssistantMarkdown } from "@app/components/AiAssistantMarkdown";

/**
 * "Pangolin AI": a floating chat panel on the right for org admins. It
 * answers from the docs and, through this server's MCP tools, looks at and
 * changes the user's setup as the user (`POST /ai-assistant/chat`). When the
 * server requires approvals, changes wait for Approve/Deny in the chat. On
 * Pangolin Cloud it also links to the email support form and takes votes on
 * answers. The conversation is kept in this browser per user.
 *
 * The panel is non-modal on purpose (not a Credenza), so the user can keep
 * following the steps in the dashboard. It can be minimized to a small pill
 * in the corner when it's in the way; the conversation is kept.
 */

// keep in sync with the limits in server/routers/aiAssistant/chat.ts
const MAX_MESSAGES = 40;
const MAX_MESSAGE_CHARS = 4_000;

type Mode = PanelMode;
type Vote = -1 | 0 | 1;
type View = "chat" | "email" | "history";
type Chat = ReturnType<typeof useChat<UIMessage>>;

/** answer votes, chats and approvals, shared by the panel's parts */
type AskAiContextValue = {
    /** Pangolin Cloud: email support and votes on answers */
    cloud: boolean;
    votes: Record<string, Vote>;
    vote: (messageId: string, vote: Vote) => void;
    userId: string;
    /** starts a new chat; the current one stays in the history */
    newChat: () => void;
    /** the chat that's open, to mark it in the history */
    threadId: string;
    openChat: (threadId: string) => void;
    deleteChat: (threadId: string) => void;
    /** allowAll: approve every pending change, and all changes from now on */
    respondToApproval: (
        approvalId: string,
        approved: boolean,
        allowAll?: boolean
    ) => void;
    /** the server's ai_agent.approvals setting */
    approvalMode: "always" | "user_choice" | "never";
    /** the user chose to allow all changes (user_choice only) */
    autoApprove: boolean;
    setAutoApprove: (value: boolean) => void;
    /** whether a page is one the user may be sent to from the chat */
    canOpen: (path: string) => boolean;
};
const AskAiContext = createContext<AskAiContextValue | null>(null);

function useAskAiContext() {
    const ctx = use(AskAiContext);
    if (!ctx) throw new Error("Ask AI components must be inside <AskAi>");
    return ctx;
}

// not crypto.randomUUID, which browsers only provide over HTTPS or on localhost
const newThreadId = () => uuidv4();

// the user's choice to allow all changes, kept per user in this browser
const autoApproveKey = (userId: string) => `pangolin-ai-auto-approve:${userId}`;
function loadAutoApprove(userId: string): boolean {
    try {
        return localStorage.getItem(autoApproveKey(userId)) === "true";
    } catch {
        return false;
    }
}
function saveAutoApprove(userId: string, value: boolean) {
    try {
        if (value) localStorage.setItem(autoApproveKey(userId), "true");
        else localStorage.removeItem(autoApproveKey(userId));
    } catch {
        // storage full or blocked: it lasts until the page reloads
    }
}

/** tools that only look things up (docs, website); the rest are Pangolin's */
const LOOKUP_TOOLS = new Set([
    OPEN_PAGE_TOOL,
    "search_docs",
    "read_page",
    "get_latest_versions",
    "get_release_notes",
    "get_pricing",
    "get_plan_features",
    "estimate_price",
    "search_site",
    "read_site_page",
    "list_articles"
]);

function toolNameOf(part: { type: string; toolName?: string }) {
    return part.toolName ?? part.type.slice("tool-".length);
}

function isToolPart(part: { type: string }) {
    return part.type === "dynamic-tool" || part.type.startsWith("tool-");
}

const iconButton =
    "inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-50";
const pill =
    "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border bg-muted px-3 text-xs font-semibold text-secondary-foreground transition-colors hover:bg-accent disabled:cursor-default disabled:opacity-50";
const primaryIconButton =
    "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground transition-colors hover:bg-primary/90";

type SidebarAskAiButtonProps = {
    isCollapsed: boolean;
    /** the org the user is in; the assistant works in it by default */
    orgId?: string;
    /** the conversation is kept per user */
    userId: string;
    /** Pangolin Cloud: email support and votes on answers */
    cloud: boolean;
    /** what the assistant may open: these orgs' pages, and /admin for server admins */
    adminOrgIds: string[];
    serverAdmin: boolean;
};

export function SidebarAskAiButton({
    isCollapsed,
    orgId,
    userId,
    cloud,
    adminOrgIds,
    serverAdmin
}: SidebarAskAiButtonProps) {
    const [mode, setModeState] = useState<Mode>("closed");
    // kept per user, so the panel comes back as it was after a reload
    const setMode = useCallback(
        (next: Mode) => {
            setModeState(next);
            savePanelMode(userId, next);
        },
        [userId]
    );
    const [mounted, setMounted] = useState(false);
    const t = useTranslations();

    // read after mount: the server renders it closed
    useEffect(() => {
        setModeState(loadPanelMode(userId));
        setMounted(true);
    }, [userId]);

    const open = () => setMode("open");
    const label = t("askAiAssistantName");
    const supportLabel = t("askAiGetSupport");

    const trigger = isCollapsed ? (
        <TooltipProvider>
            <Tooltip>
                <TooltipTrigger asChild>
                    <Button
                        size="icon"
                        className="w-8 h-8"
                        variant="outline"
                        aria-label={label}
                        aria-expanded={mode === "open"}
                        onClick={open}
                    >
                        <Sparkles className="h-4 w-4" />
                    </Button>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={8}>
                    <p>{label}</p>
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    ) : (
        <Button
            variant="outline"
            className="w-full justify-center gap-2"
            aria-expanded={mode === "open"}
            onClick={open}
        >
            <Sparkles className="h-4 w-4" />
            {label}
        </Button>
    );

    const supportTrigger = isCollapsed ? (
        <TooltipProvider>
            <Tooltip>
                <TooltipTrigger asChild>
                    <Button
                        size="icon"
                        className="mt-1 w-8 h-8 text-muted-foreground"
                        variant="ghost"
                        aria-label={supportLabel}
                        aria-expanded={mode === "open"}
                        onClick={open}
                    >
                        <LifeBuoy className="h-4 w-4" />
                    </Button>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={8}>
                    <p>{supportLabel}</p>
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    ) : (
        // looks like the footer links right below it (LayoutSidebar)
        <button
            type="button"
            className="mt-2 block cursor-pointer text-left text-xs text-muted-foreground"
            aria-expanded={mode === "open"}
            onClick={open}
        >
            {supportLabel}
        </button>
    );

    return (
        <>
            {trigger}
            {/* same panel: people who need support may not think to click the AI button */}
            {cloud && supportTrigger}
            {mounted &&
                createPortal(
                    <AskAi
                        mode={mode}
                        setMode={setMode}
                        orgId={orgId}
                        userId={userId}
                        cloud={cloud}
                        adminOrgIds={adminOrgIds}
                        serverAdmin={serverAdmin}
                    />,
                    document.body
                )}
        </>
    );
}

/** owns the conversation, so it survives minimizing and closing the panel */
function AskAi({
    mode,
    setMode,
    orgId,
    userId,
    cloud,
    adminOrgIds,
    serverAdmin
}: {
    mode: Mode;
    setMode: (mode: Mode) => void;
    orgId?: string;
    userId: string;
    cloud: boolean;
    adminOrgIds: string[];
    serverAdmin: boolean;
}) {
    const { env } = useEnvContext();
    const router = useRouter();
    const queryClient = useQueryClient();
    // refreshing after a change: once it lands, the page content remounts
    const [refreshing, startRefresh] = useTransition();
    const refreshedAfterChange = useRef(false);
    useEffect(() => {
        if (refreshing || !refreshedAfterChange.current) return;
        refreshedAfterChange.current = false;
        window.dispatchEvent(new Event(AI_CHANGED_EVENT));
    }, [refreshing]);
    const [view, setView] = useState<View>("chat");
    const [input, setInput] = useState("");
    const [votes, setVotes] = useState<Record<string, Vote>>({});
    // rendered only in the browser (after mount), so storage is there
    const [saved] = useState(() =>
        loadCurrentChat(window.localStorage, userId)
    );

    // one thread per conversation ("Clear chat" starts a new one), tagged
    // with the org the user is in when they ask
    const threadId = useRef(saved?.threadId ?? newThreadId());

    // only where the server leaves approvals to users; a read-only assistant
    // makes no changes, so there's nothing to allow
    const approvalMode = env.flags.aiAssistantReadOnly
        ? "always"
        : env.flags.aiAssistantApprovals;
    const [autoApprove, setAutoApproveState] = useState(
        () => approvalMode === "user_choice" && loadAutoApprove(userId)
    );
    const autoApproveRef = useRef(autoApprove);
    const setAutoApprove = useCallback(
        (value: boolean) => {
            autoApproveRef.current = value;
            setAutoApproveState(value);
            saveAutoApprove(userId, value);
        },
        [userId]
    );
    const orgIdRef = useRef(orgId);
    useEffect(() => {
        orgIdRef.current = orgId;
    }, [orgId]);

    const [transport] = useState(() => {
        const { baseURL } = resolveClientApiBaseUrl({
            env,
            windowLocation: window.location
        });
        return new DefaultChatTransport<UIMessage>({
            api: `${baseURL}/ai-assistant/chat`,
            credentials: "include",
            headers: { "X-CSRF-Token": "x-csrf-protection" },
            // the whole conversation, tool calls and approvals included, so
            // the assistant remembers what it looked up and did
            prepareSendMessagesRequest: ({ messages }) => ({
                body: {
                    messages: messages.slice(-MAX_MESSAGES),
                    path: window.location.pathname,
                    threadId: threadId.current,
                    orgId: orgIdRef.current,
                    autoApprove: autoApproveRef.current
                }
            })
        });
    });
    // the latest values for the tool call handler below
    const navigationRef = useRef({ adminOrgIds, serverAdmin });
    useEffect(() => {
        navigationRef.current = { adminOrgIds, serverAdmin };
    }, [adminOrgIds, serverAdmin]);
    const chatRef = useRef<Chat | null>(null);

    const chat = useChat({
        id: `ask-pangolin-ai:${userId}`,
        transport,
        messages: saved?.messages,
        // carry on once every pending change is approved or denied, or
        // once a page the assistant asked for is open
        sendAutomaticallyWhen: (options) =>
            lastAssistantMessageIsCompleteWithApprovalResponses(options) ||
            lastAssistantMessageIsCompleteWithToolCalls(options),
        // open_dashboard_page runs here: only paths of the orgs the user
        // administers (and /admin for server admins)
        onToolCall: ({ toolCall }) => {
            if (toolCall.toolName !== OPEN_PAGE_TOOL) return;
            const addToolOutput = chatRef.current!.addToolOutput;
            const path = (toolCall.input as { path?: unknown })?.path;
            if (
                typeof path !== "string" ||
                !canOpenDashboardPath(path, navigationRef.current)
            ) {
                void addToolOutput({
                    state: "output-error",
                    tool: OPEN_PAGE_TOOL,
                    toolCallId: toolCall.toolCallId,
                    errorText:
                        "That page can't be opened: only pages of organizations where the user is admin (and /admin for server admins)."
                });
                return;
            }
            const output: OpenPageOutput = {
                opened: path,
                from: window.location.pathname + window.location.search
            };
            router.push(path);
            void addToolOutput({
                tool: OPEN_PAGE_TOOL,
                toolCallId: toolCall.toolCallId,
                output
            });
        },
        onFinish: ({ message }) => {
            // the assistant changed something: show it in the dashboard
            const changed = message.parts.some(
                (p) =>
                    isToolPart(p) &&
                    !LOOKUP_TOOLS.has(toolNameOf(p as { type: string })) &&
                    !isReadToolName(toolNameOf(p as { type: string })) &&
                    (p as { state?: string }).state === "output-available"
            );
            if (changed) {
                refreshedAfterChange.current = true;
                startRefresh(() => router.refresh());
                void queryClient.invalidateQueries();
            }
        }
    });

    useEffect(() => {
        chatRef.current = chat;
    }, [chat]);

    // keep the conversation between page loads, once each answer is done
    const { messages, status } = chat;
    useEffect(() => {
        if (status === "streaming" || status === "submitted") return;
        saveChat(window.localStorage, userId, {
            threadId: threadId.current,
            messages
        });
    }, [messages, status, userId]);

    const { setMessages, addToolApprovalResponse } = chat;
    // the chat that's open, as state too so the history can mark it
    const [openThreadId, setOpenThreadId] = useState(threadId.current);
    const switchTo = useCallback(
        (id: string, messages: UIMessage[]) => {
            threadId.current = id;
            setOpenThreadId(id);
            setMessages(messages);
            setVotes({});
            setCurrentChat(window.localStorage, userId, id);
        },
        [setMessages, userId]
    );
    const newChat = useCallback(() => switchTo(newThreadId(), []), [switchTo]);
    const openChat = useCallback(
        (id: string) => {
            const chat = loadChat(window.localStorage, userId, id);
            if (chat) switchTo(chat.threadId, chat.messages);
            setView("chat");
        },
        [switchTo, userId]
    );
    const removeChat = useCallback(
        (id: string) => {
            deleteChat(window.localStorage, userId, id);
            if (id === threadId.current) newChat();
        },
        [newChat, userId]
    );
    const respondToApproval = useCallback(
        (approvalId: string, approved: boolean, allowAll?: boolean) => {
            if (!(approved && allowAll)) {
                void addToolApprovalResponse({ id: approvalId, approved });
                return;
            }
            setAutoApprove(true);
            // the other changes waiting in this answer go through too; the
            // answer carries on once the last is approved
            const pending = new Set([approvalId]);
            for (const part of chat.messages.at(-1)?.parts ?? []) {
                const p = part as ToolPart;
                if (
                    isToolPart(p) &&
                    p.state === "approval-requested" &&
                    p.approval
                ) {
                    pending.add(p.approval.id);
                }
            }
            for (const id of pending) {
                void addToolApprovalResponse({ id, approved: true });
            }
        },
        [addToolApprovalResponse, setAutoApprove, chat.messages]
    );
    const vote = useCallback(
        (messageId: string, value: Vote) => {
            setVotes((prev) => ({ ...prev, [messageId]: value }));
            // best effort: a lost vote isn't worth bothering the user about
            createApiClient({ env })
                .post("/ai-assistant/feedback", { messageId, vote: value })
                .catch(() => {});
        },
        [env]
    );
    const context = useMemo(
        () => ({
            cloud,
            votes,
            vote,
            userId,
            newChat,
            threadId: openThreadId,
            openChat,
            deleteChat: removeChat,
            respondToApproval,
            approvalMode,
            autoApprove,
            setAutoApprove,
            canOpen: (path: string) =>
                canOpenDashboardPath(path, { adminOrgIds, serverAdmin })
        }),
        [
            cloud,
            votes,
            vote,
            userId,
            newChat,
            openThreadId,
            openChat,
            removeChat,
            respondToApproval,
            approvalMode,
            autoApprove,
            setAutoApprove,
            adminOrgIds,
            serverAdmin
        ]
    );

    // Esc minimizes, so the conversation is one click away
    useEffect(() => {
        if (mode !== "open") return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault();
                setMode("minimized");
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [mode, setMode]);

    // wide screens: the dashboard slides over to make room for the docked
    // panel (see `html[data-ai-open]` in globals.css). Follows `open` directly
    // so the page moves back as the panel slides out.
    const open = mode === "open";
    useEffect(() => {
        document.documentElement.toggleAttribute("data-ai-open", open);
        return () => document.documentElement.removeAttribute("data-ai-open");
    }, [open]);

    // keep the panel mounted until its slide-out transition has finished
    const [panelMounted, setPanelMounted] = useState(open);
    if (open && !panelMounted) setPanelMounted(true);
    useEffect(() => {
        if (open || !panelMounted) return;
        const timer = window.setTimeout(() => setPanelMounted(false), 200);
        return () => window.clearTimeout(timer);
    }, [open, panelMounted]);

    return (
        <AskAiContext value={context}>
            {panelMounted && (
                <AskAiPanel
                    open={open}
                    chat={chat}
                    view={view}
                    setView={setView}
                    input={input}
                    setInput={setInput}
                    onMinimize={() => setMode("minimized")}
                    onClose={() => setMode("closed")}
                />
            )}
            {mode === "minimized" && (
                <MinimizedPill
                    chat={chat}
                    onRestore={() => setMode("open")}
                    onClose={() => setMode("closed")}
                />
            )}
        </AskAiContext>
    );
}

function AskAiPanel({
    open,
    chat,
    view,
    setView,
    input,
    setInput,
    onMinimize,
    onClose
}: {
    open: boolean;
    chat: Chat;
    view: View;
    setView: (view: View) => void;
    input: string;
    setInput: (value: string) => void;
    onMinimize: () => void;
    onClose: () => void;
}) {
    const t = useTranslations();
    const { cloud } = useAskAiContext();
    const panelRef = useRef<HTMLDivElement>(null);
    const width = usePanelWidth();

    return (
        <div
            ref={panelRef}
            role="dialog"
            aria-modal={false}
            aria-label={t("askAiAssistantName")}
            aria-hidden={!open}
            inert={!open}
            className={cn(
                "fixed z-50 flex flex-col rounded-2xl border bg-card text-card-foreground",
                "shadow-xl",
                // phones: an overlay card
                "inset-x-2 top-4 bottom-2",
                // up to 1439px: a card floating over the page on the right
                "sm:inset-x-auto sm:top-4 sm:right-4 sm:bottom-4 sm:w-[var(--ai-panel-width)]",
                // 1440px and up: docked on the right; the page makes room (globals.css)
                "min-[90rem]:top-0 min-[90rem]:right-0 min-[90rem]:bottom-0 min-[90rem]:rounded-none min-[90rem]:border-0 min-[90rem]:border-l min-[90rem]:shadow-none",
                open
                    ? "animate-[ask-ai-in_200ms_var(--ease-brand)] min-[90rem]:animate-[ask-ai-panel-in_200ms_var(--ease-brand)]"
                    : "pointer-events-none translate-y-2 opacity-0 transition-[translate,opacity] duration-200 min-[90rem]:translate-x-full min-[90rem]:translate-y-0 min-[90rem]:opacity-100"
            )}
        >
            {/* outside the panel's border, like the left sidebar's handle */}
            {open && <PanelResizeHandle panelRef={panelRef} width={width} />}
            {/* clips the content to the rounded corners; the handle stays outside it */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[inherit]">
                <div className="flex items-start gap-1 border-b bg-muted/50 px-4 py-3">
                    <div className="flex-1 pr-1">
                        <p className="flex items-center gap-1.5 text-sm font-bold">
                            <Sparkles className="size-4 text-primary" />
                            {t("askAiAssistantName")}
                        </p>
                        <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
                            {t("askAiDisclaimer")}
                        </p>
                    </div>
                    <button
                        type="button"
                        className={cn(
                            iconButton,
                            view === "history" && "bg-accent text-foreground"
                        )}
                        aria-label={t("askAiHistory")}
                        title={t("askAiHistory")}
                        aria-pressed={view === "history"}
                        disabled={isBusy(chat.status)}
                        onClick={() =>
                            setView(view === "history" ? "chat" : "history")
                        }
                    >
                        <History className="size-4" />
                    </button>
                    <button
                        type="button"
                        className={iconButton}
                        aria-label={t("askAiMinimize")}
                        title={t("askAiMinimize")}
                        onClick={onMinimize}
                    >
                        <Minus className="size-4" />
                    </button>
                    <button
                        type="button"
                        className={cn(iconButton, "-mr-1.5")}
                        aria-label={t("close")}
                        title={t("close")}
                        onClick={onClose}
                    >
                        <X className="size-4" />
                    </button>
                </div>

                {view === "chat" ? (
                    <>
                        <MessageList chat={chat} className="min-h-0 flex-1" />
                        <div className="p-3 pt-0">
                            <div className="rounded-xl border bg-background shadow-xs transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
                                <ChatInput
                                    chat={chat}
                                    input={input}
                                    setInput={setInput}
                                />
                                <InputActions chat={chat} />
                            </div>
                            {cloud && (
                                <EmailSupportCallout
                                    onClick={() => setView("email")}
                                />
                            )}
                        </div>
                    </>
                ) : view === "history" ? (
                    <ChatHistory onBack={() => setView("chat")} />
                ) : (
                    <div className="flex-1 overflow-y-auto p-4">
                        <button
                            type="button"
                            className={cn(pill, "mb-4")}
                            onClick={() => setView("chat")}
                        >
                            <ArrowLeft className="size-3.5" />
                            {t("askAiBackToChat")}
                        </button>
                        <SupportEmailForm
                            description={t("askAiEmailFormDescription")}
                            cancelLabel={t("askAiBackToChat")}
                            onCancel={() => setView("chat")}
                        />
                    </div>
                )}
            </div>
        </div>
    );
}

/**
 * The panel's width: dragged by the user, kept in this browser, and set as
 * --ai-panel-width so the docked panel and the page beside it both follow.
 */
function usePanelWidth() {
    const [width, setWidthState] = useState(() =>
        clampPanelWidth(loadPanelWidth(), window.innerWidth)
    );
    useEffect(() => {
        document.documentElement.style.setProperty(
            "--ai-panel-width",
            `${width}px`
        );
    }, [width]);
    // a smaller window can push it past its limit
    useEffect(() => {
        const onResize = () =>
            setWidthState((w) => clampPanelWidth(w, window.innerWidth));
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, []);
    // every change the user makes is saved as it happens, so the width is
    // kept even when a drag never reports its end (released outside the
    // window, a cancelled gesture). A smaller window clamping it isn't saved.
    const setWidth = useCallback((next: number) => {
        const clamped = clampPanelWidth(next, window.innerWidth);
        setWidthState(clamped);
        savePanelWidth(clamped);
    }, []);
    return { value: width, set: setWidth };
}

/** the left edge of the panel: drag (or arrow keys) to resize, double-click to reset */
function PanelResizeHandle({
    panelRef,
    width
}: {
    panelRef: React.RefObject<HTMLDivElement | null>;
    width: ReturnType<typeof usePanelWidth>;
}) {
    const t = useTranslations();
    const dragging = useRef(false);

    const widthAt = (clientX: number) => {
        const right =
            panelRef.current?.getBoundingClientRect().right ??
            window.innerWidth;
        return right - clientX;
    };
    const stop = () => {
        dragging.current = false;
        document.documentElement.removeAttribute("data-ai-resizing");
    };

    return (
        <SidebarEdgeHandle
            className="absolute top-1/2 -left-2.5 hidden -translate-y-1/2 cursor-col-resize touch-none sm:flex"
            role="separator"
            aria-orientation="vertical"
            aria-label={t("askAiResizePanel")}
            title={t("askAiResizePanel")}
            aria-valuenow={width.value}
            aria-valuemin={AI_PANEL_MIN_WIDTH}
            aria-valuemax={AI_PANEL_MAX_WIDTH}
            onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                dragging.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                document.documentElement.setAttribute("data-ai-resizing", "");
            }}
            onPointerMove={(e) => {
                if (dragging.current) width.set(widthAt(e.clientX));
            }}
            onPointerUp={stop}
            onPointerCancel={stop}
            onLostPointerCapture={stop}
            onDoubleClick={() => width.set(AI_PANEL_DEFAULT_WIDTH)}
            onKeyDown={(e) => {
                const step = e.shiftKey ? 64 : 16;
                if (e.key === "ArrowLeft") width.set(width.value + step);
                else if (e.key === "ArrowRight") width.set(width.value - step);
                else return;
                e.preventDefault();
            }}
        />
    );
}

/** past chats kept in this browser: open one, delete one, or start anew */
function ChatHistory({ onBack }: { onBack: () => void }) {
    const t = useTranslations();
    const { userId, threadId, openChat, deleteChat, newChat } =
        useAskAiContext();
    // read when shown, and again after a delete
    const [chats, setChats] = useState(() =>
        listChats(window.localStorage, userId)
    );

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center gap-1.5 px-4 pt-4 pb-2">
                <button type="button" className={pill} onClick={onBack}>
                    <ArrowLeft className="size-3.5" />
                    {t("askAiBackToChat")}
                </button>
                <button
                    type="button"
                    className={cn(pill, "ml-auto")}
                    onClick={() => {
                        newChat();
                        onBack();
                    }}
                >
                    <Plus className="size-3.5" />
                    {t("askAiNewChat")}
                </button>
            </div>
            {chats.length === 0 ? (
                <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                    {t("askAiHistoryEmpty")}
                </p>
            ) : (
                <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
                    {chats.map((chat) => (
                        <li key={chat.threadId} className="group relative">
                            <button
                                type="button"
                                className={cn(
                                    "flex w-full cursor-pointer flex-col rounded-lg px-2 py-2 pr-9 text-left transition-colors hover:bg-accent",
                                    chat.threadId === threadId && "bg-accent"
                                )}
                                aria-current={
                                    chat.threadId === threadId || undefined
                                }
                                onClick={() => openChat(chat.threadId)}
                            >
                                <span className="truncate text-sm font-medium">
                                    {chat.title || t("askAiUntitledChat")}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    <Timestamp value={chat.updatedAt} />
                                </span>
                            </button>
                            <button
                                type="button"
                                className={cn(
                                    iconButton,
                                    "absolute top-1/2 right-1 size-7 -translate-y-1/2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                                )}
                                aria-label={t("askAiDeleteChat")}
                                title={t("askAiDeleteChat")}
                                onClick={() => {
                                    deleteChat(chat.threadId);
                                    setChats(
                                        listChats(window.localStorage, userId)
                                    );
                                }}
                            >
                                <Trash2 className="size-3.5" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

/** the minimized panel: a pill in the corner, like the docs' floating bar */
function MinimizedPill({
    chat,
    onRestore,
    onClose
}: {
    chat: Chat;
    onRestore: () => void;
    onClose: () => void;
}) {
    const t = useTranslations();
    const busy = isBusy(chat.status);

    return (
        <div
            role="region"
            aria-label={t("askAiAssistantName")}
            className="fixed right-4 bottom-4 z-50 flex animate-[ask-ai-in_200ms_var(--ease-brand)] items-center gap-1 rounded-full border bg-background py-1.5 pr-1.5 pl-2 shadow-md"
        >
            <button
                type="button"
                className="flex min-w-0 cursor-pointer items-center gap-2 rounded-full py-1 pr-2 text-sm"
                onClick={onRestore}
            >
                <span className="inline-flex size-6 items-center justify-center text-primary">
                    {busy ? (
                        <Loader2 className="size-4 animate-spin" />
                    ) : (
                        <Sparkles className="size-4" />
                    )}
                </span>
                <span className="truncate font-medium">
                    {busy ? t("askAiAnswering") : t("askAiAssistantName")}
                </span>
            </button>
            <button
                type="button"
                className={iconButton}
                aria-label={t("close")}
                title={t("close")}
                onClick={onClose}
            >
                <X className="size-4" />
            </button>
            <button
                type="button"
                className={cn(primaryIconButton, "size-8")}
                aria-label={t("askAiRestore")}
                title={t("askAiRestore")}
                onClick={onRestore}
            >
                <Maximize2 className="size-3.5" strokeWidth={2.5} />
            </button>
        </div>
    );
}

function EmailSupportCallout({ onClick }: { onClick: () => void }) {
    const t = useTranslations();
    return (
        <div className="mt-2 flex items-center gap-3 px-1">
            <p className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">
                <span className="font-semibold text-foreground">
                    {t("askAiStillNeedHelp")}
                </span>{" "}
                {t("askAiEmailSupportDescription")}
            </p>
            <button type="button" className={pill} onClick={onClick}>
                <Mail className="size-3.5" />
                {t("askAiEmailSupport")}
            </button>
        </div>
    );
}

function InputActions({ chat }: { chat: Chat }) {
    const t = useTranslations();
    const { newChat, autoApprove, setAutoApprove } = useAskAiContext();
    const busy = isBusy(chat.status);
    const hasMessages = chat.messages.length > 0;

    if (!hasMessages && !autoApprove) return null;

    return (
        <div className="flex items-center gap-1.5 px-2 pb-2">
            {hasMessages &&
                !busy &&
                chat.messages.at(-1)?.role === "assistant" && (
                    <button
                        type="button"
                        className={pill}
                        onClick={() => void chat.regenerate()}
                    >
                        <RotateCcw className="size-3.5" />
                        {t("askAiRetry")}
                    </button>
                )}
            {hasMessages && (
                <button
                    type="button"
                    className={pill}
                    disabled={busy}
                    onClick={newChat}
                >
                    <Plus className="size-3.5" />
                    {t("askAiNewChat")}
                </button>
            )}
            {autoApprove && (
                <button
                    type="button"
                    className={cn(pill, "ml-auto pr-2")}
                    title={t("askAiAutoApproveOff")}
                    onClick={() => setAutoApprove(false)}
                >
                    <ShieldCheck className="size-3.5 text-primary" />
                    {t("askAiAutoApproveOn")}
                    <X className="size-3.5 text-muted-foreground" />
                </button>
            )}
        </div>
    );
}

function ChatInput({
    chat,
    input,
    setInput
}: {
    chat: Chat;
    input: string;
    setInput: (value: string) => void;
}) {
    const t = useTranslations();
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const busy = isBusy(chat.status);

    useEffect(() => {
        if (!busy) textareaRef.current?.focus();
    }, [busy]);

    const onSubmit = (e?: SyntheticEvent) => {
        e?.preventDefault();
        const text = input.trim();
        if (!text || busy || text.length > MAX_MESSAGE_CHARS) return;
        void chat.sendMessage({ text });
        setInput("");
    };

    const tooLong = input.length > MAX_MESSAGE_CHARS;
    const field = "col-start-1 row-start-1 max-h-40 px-2 py-1.5 text-sm";

    return (
        <form onSubmit={onSubmit}>
            <div className="flex items-end gap-2 p-2">
                {/* auto-growing textarea: an invisible copy sizes the grid cell */}
                <div className="grid min-w-0 flex-1">
                    <textarea
                        ref={textareaRef}
                        rows={1}
                        value={input}
                        placeholder={
                            busy
                                ? t("askAiAnswering")
                                : t("askAiInputPlaceholder")
                        }
                        aria-label={t("askAiInputPlaceholder")}
                        className={cn(
                            field,
                            "resize-none overflow-y-auto bg-transparent placeholder:text-muted-foreground focus-visible:outline-none"
                        )}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={(e) => {
                            // keyCode 229: IME composition in Safari
                            if (e.nativeEvent.isComposing || e.keyCode === 229)
                                return;
                            // while answering, Enter does nothing (no send, no
                            // new line): the message waits until it can be sent
                            if (e.key === "Enter" && !e.shiftKey) onSubmit(e);
                        }}
                    />
                    <div
                        aria-hidden
                        className={cn(
                            field,
                            "invisible overflow-hidden break-words whitespace-pre-wrap"
                        )}
                    >
                        {`${input}\n`}
                    </div>
                </div>
                {busy ? (
                    <button
                        type="button"
                        aria-label={t("askAiStop")}
                        className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-foreground text-background"
                        onClick={() => void chat.stop()}
                    >
                        <Square className="size-3 fill-current" />
                    </button>
                ) : (
                    <button
                        type="submit"
                        aria-label={t("askAiSend")}
                        disabled={!input.trim() || tooLong}
                        className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-default disabled:bg-muted disabled:text-muted-foreground"
                    >
                        <ArrowUp className="size-4" strokeWidth={2.5} />
                    </button>
                )}
            </div>
            {tooLong && (
                <p className="px-3 pb-2 text-xs text-destructive">
                    {t("askAiMessageTooLong", { max: MAX_MESSAGE_CHARS })}
                </p>
            )}
        </form>
    );
}

function MessageList({ chat, className }: { chat: Chat; className?: string }) {
    const t = useTranslations();
    const containerRef = useRef<HTMLDivElement>(null);
    const messages = chat.messages.filter((m) => m.role !== "system");
    const empty = messages.length === 0;

    // stick to the bottom while the answer streams in
    useEffect(() => {
        const container = containerRef.current;
        const content = container?.firstElementChild;
        if (!container || !content) return;
        const scroll = () =>
            container.scrollTo({ top: container.scrollHeight });
        const observer = new ResizeObserver(scroll);
        observer.observe(content);
        scroll();
        return () => observer.disconnect();
    }, [empty]);

    // questions that fit the page the user is on, unless the server turns
    // them off (ai_agent.suggestions)
    const { env } = useEnvContext();
    const pathname = usePathname();
    const suggestions = env.flags.aiAssistantSuggestions
        ? suggestionsFor(pathname, {
              readOnly: env.flags.aiAssistantReadOnly
          }).map((key) => t(key))
        : [];

    return (
        <div
            ref={containerRef}
            className={cn(
                "flex min-w-0 flex-col overflow-y-auto overscroll-contain py-4",
                className
            )}
            style={{
                maskImage:
                    "linear-gradient(to bottom, transparent, white 1rem, white calc(100% - 1rem), transparent 100%)"
            }}
        >
            {empty ? (
                <div className="flex flex-1 flex-col justify-end gap-2 px-3">
                    <p className="mb-1 px-1 text-sm text-muted-foreground">
                        {t(
                            env.flags.aiAssistantReadOnly
                                ? "askAiEmptyDescriptionReadOnly"
                                : "askAiEmptyDescription"
                        )}
                    </p>
                    {suggestions.map((q) => (
                        <button
                            key={q}
                            type="button"
                            className="cursor-pointer rounded-xl border bg-card px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                            onClick={() => void chat.sendMessage({ text: q })}
                        >
                            {q}
                        </button>
                    ))}
                </div>
            ) : (
                <div className="flex flex-col gap-5 px-4">
                    {messages.map((message, i) => (
                        <Message
                            key={message.id}
                            message={message}
                            complete={
                                i < messages.length - 1 ||
                                chat.status === "ready" ||
                                chat.status === "error"
                            }
                        />
                    ))}
                    {chat.status === "submitted" &&
                        messages.at(-1)?.role === "user" && (
                            <p className="flex items-center gap-2 text-sm text-muted-foreground">
                                <Loader2 className="size-4 animate-spin" />
                                {t("askAiThinking")}
                            </p>
                        )}
                    {chat.error && (
                        <div className="rounded-lg border bg-muted/50 p-3">
                            <p className="mb-1 text-xs text-muted-foreground">
                                {t("askAiRequestFailed")}
                            </p>
                            <p className="text-sm">
                                {errorText(chat.error) ??
                                    t("askAiGenericError")}
                            </p>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

function isBusy(status: Chat["status"]) {
    return status === "streaming" || status === "submitted";
}

type ToolPart = {
    type: string;
    toolName?: string;
    toolCallId: string;
    state: string;
    input?: { query?: string; path?: string } & Record<string, unknown>;
    output?: unknown;
    approval?: { id: string; approved?: boolean };
};

function MessageFeedback({ messageId }: { messageId: string }) {
    const t = useTranslations();
    const { votes, vote } = useAskAiContext();
    const current = votes[messageId] ?? 0;

    return (
        <div className="mt-1.5 -ml-1.5 flex items-center gap-0.5 text-muted-foreground">
            {([1, -1] as const).map((value) => {
                const active = current === value;
                const Icon = value === 1 ? ThumbsUp : ThumbsDown;
                return (
                    <button
                        key={value}
                        type="button"
                        aria-label={t(
                            value === 1
                                ? "askAiGoodResponse"
                                : "askAiBadResponse"
                        )}
                        title={t(
                            value === 1
                                ? "askAiGoodResponse"
                                : "askAiBadResponse"
                        )}
                        aria-pressed={active}
                        className={cn(
                            "inline-flex size-7 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-accent hover:text-foreground",
                            active && "text-primary"
                        )}
                        onClick={() => vote(messageId, active ? 0 : value)}
                    >
                        <Icon
                            className={cn("size-3.5", active && "fill-current")}
                        />
                    </button>
                );
            })}
            {current !== 0 && (
                <span className="ml-1 text-xs">{t("askAiFeedbackThanks")}</span>
            )}
        </div>
    );
}

function Message({
    message,
    complete
}: {
    message: UIMessage;
    complete: boolean;
}) {
    const t = useTranslations();
    const { cloud } = useAskAiContext();
    let text = "";
    const toolCalls: ToolPart[] = [];

    for (const part of message.parts) {
        if (part.type === "text") text += part.text;
        else if (
            part.type === "dynamic-tool" ||
            part.type.startsWith("tool-")
        ) {
            const p = part as unknown as ToolPart;
            if (p.toolCallId) toolCalls.push(p);
        }
    }

    if (message.role === "user") {
        return (
            <div className="ml-8 self-end whitespace-pre-wrap rounded-2xl rounded-br-md bg-muted px-3 py-2 text-sm">
                {text}
            </div>
        );
    }

    return (
        <div>
            <p className="mb-1.5 text-sm font-bold text-primary">
                {t("askAiAssistantName")}
            </p>
            {toolCalls.length > 0 && (
                <div className="mb-2 flex flex-col gap-1">
                    {toolCalls.map((call) => (
                        <ToolActivity key={call.toolCallId} part={call} />
                    ))}
                </div>
            )}
            {text && <AiAssistantMarkdown text={text} />}
            {cloud && complete && text && (
                <MessageFeedback messageId={message.id} />
            )}
        </div>
    );
}

function ToolActivity({ part }: { part: ToolPart }) {
    const t = useTranslations();
    const router = useRouter();
    const { canOpen } = useAskAiContext();
    const name = toolNameOf(part);
    if (part.state === "approval-requested" && part.approval) {
        return <ApprovalRequest part={part} approvalId={part.approval.id} />;
    }
    if (name === OPEN_PAGE_TOOL) return <OpenedPage part={part} />;

    const lookup = LOOKUP_TOOLS.has(name);
    const done = part.state === "output-available";
    const denied = part.state === "output-denied";
    const failed = part.state === "output-error";
    const waiting = part.state === "approval-responded";
    const query = part.input?.query ?? "…";
    const path = part.input?.path?.replace(/^https?:\/\/[^/]+/, "") || "…";

    let label: string;
    switch (name) {
        case "search_docs":
            label = t(
                done ? "askAiToolSearchedDocs" : "askAiToolSearchingDocs",
                { query }
            );
            break;
        case "read_page":
        case "read_site_page":
            label = t(done ? "askAiToolReadPage" : "askAiToolReadingPage", {
                path
            });
            break;
        case "get_latest_versions":
        case "get_release_notes":
            label = t(
                done ? "askAiToolCheckedReleases" : "askAiToolCheckingReleases"
            );
            break;
        case "get_pricing":
        case "get_plan_features":
        case "estimate_price":
            label = t(
                done ? "askAiToolCheckedPricing" : "askAiToolCheckingPricing"
            );
            break;
        case "search_site":
        case "list_articles":
            label = t(
                done ? "askAiToolSearchedWebsite" : "askAiToolSearchingWebsite"
            );
            break;
        default:
            label = t(done ? "askAiToolUsed" : "askAiToolUsing", { name });
    }
    if (denied) label = t("askAiToolDenied", { name });
    else if (failed) {
        label = lookup
            ? t("askAiToolFailed")
            : t("askAiToolCallFailed", { name });
    }

    const Icon = !lookup
        ? Wrench
        : name.startsWith("search")
          ? Search
          : FileText;

    // a change links to what it changed; the user decides whether to go
    const openPath =
        done && !lookup && !isReadToolName(name)
            ? dashboardPathOf(part.output)
            : null;

    return (
        <div className="flex min-w-0 items-center gap-2 rounded-lg border bg-muted/50 px-2 py-1.5 text-xs text-muted-foreground">
            {done || failed || denied || waiting ? (
                <Icon className="size-3.5 shrink-0" />
            ) : (
                <Loader2 className="size-3.5 shrink-0 animate-spin" />
            )}
            <p
                className={cn(
                    "min-w-0 flex-1 truncate",
                    (failed || denied) && "text-destructive"
                )}
            >
                {label}
            </p>
            {openPath && canOpen(openPath) && (
                <button
                    type="button"
                    className="shrink-0 cursor-pointer font-medium text-foreground hover:underline"
                    onClick={() => router.push(openPath)}
                >
                    {t("askAiOpen")}
                </button>
            )}
        </div>
    );
}

/** a page the assistant opened, with the way back to where the user was */
function OpenedPage({ part }: { part: ToolPart }) {
    const t = useTranslations();
    const router = useRouter();
    const path = part.input?.path ?? "…";
    const output = part.output as OpenPageOutput | undefined;
    const failed = part.state === "output-error";
    const done = part.state === "output-available";

    return (
        <div className="flex min-w-0 items-center gap-2 rounded-lg border bg-muted/50 px-2 py-1.5 text-xs text-muted-foreground">
            {done || failed ? (
                <SquareArrowOutUpRight className="size-3.5 shrink-0" />
            ) : (
                <Loader2 className="size-3.5 shrink-0 animate-spin" />
            )}
            <p
                className={cn(
                    "min-w-0 flex-1 truncate",
                    failed && "text-destructive"
                )}
            >
                {failed
                    ? t("askAiToolPageBlocked", { path })
                    : t(done ? "askAiToolOpenedPage" : "askAiToolOpeningPage", {
                          path
                      })}
            </p>
            {done && output?.from && output.from !== output.opened && (
                <button
                    type="button"
                    className="shrink-0 cursor-pointer font-medium text-foreground hover:underline"
                    onClick={() => router.push(output.from)}
                >
                    {t("askAiGoBack")}
                </button>
            )}
        </div>
    );
}

/** a change waiting for the user: what the assistant wants to run, and why */
function ApprovalRequest({
    part,
    approvalId
}: {
    part: ToolPart;
    approvalId: string;
}) {
    const t = useTranslations();
    const { respondToApproval, approvalMode } = useAskAiContext();
    const name = toolNameOf(part);
    const [allowAll, setAllowAll] = useState(false);
    const checkboxId = `ask-ai-allow-all-${approvalId}`;

    return (
        <div className="rounded-lg border bg-card p-3 text-sm">
            <p className="flex items-center gap-2 font-medium">
                <ShieldAlert className="size-4 shrink-0 text-primary" />
                {t("askAiApprovalTitle", { name })}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
                {t("askAiApprovalDescription")}
            </p>
            {part.input && Object.keys(part.input).length > 0 && (
                <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap break-all">
                    {JSON.stringify(part.input, null, 2)}
                </pre>
            )}
            <div className="mt-3 flex items-center justify-end gap-2">
                {approvalMode === "user_choice" && (
                    <CheckboxWithLabel
                        id={checkboxId}
                        className="mr-auto [&_label]:text-xs [&_label]:font-normal [&_label]:text-muted-foreground"
                        label={t("askAiAllowAllChanges")}
                        checked={allowAll}
                        onCheckedChange={(v) => setAllowAll(v === true)}
                    />
                )}
                <Button
                    size="sm"
                    variant="outline"
                    disabled={allowAll}
                    onClick={() => respondToApproval(approvalId, false)}
                >
                    {t("askAiDeny")}
                </Button>
                <Button
                    size="sm"
                    onClick={() =>
                        respondToApproval(approvalId, true, allowAll)
                    }
                >
                    {t("askAiApprove")}
                </Button>
            </div>
        </div>
    );
}

/** API errors come back as `{ message }` JSON */
function errorText(error: Error): string | undefined {
    try {
        const parsed = JSON.parse(error.message) as { message?: string };
        if (parsed.message) return parsed.message;
    } catch {
        // not JSON
    }
    return error.message || undefined;
}
