"use client";

import { type SyntheticEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import {
    ArrowLeft,
    ArrowUp,
    FileText,
    Loader2,
    Mail,
    Maximize2,
    MessageCircle,
    Minus,
    RotateCcw,
    Search,
    Square,
    X
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { resolveClientApiBaseUrl } from "@app/lib/publicEnv";
import { cn } from "@app/lib/cn";
import { Button } from "@app/components/ui/button";
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger
} from "@app/components/ui/tooltip";
import { SupportEmailForm } from "@app/components/SupportEmailForm";
import { AiAssistantMarkdown } from "@app/components/AiAssistantMarkdown";

/**
 * "Ask Pangolin AI" (Pangolin Cloud only): a floating chat panel on the right
 * that answers from the docs. It looks and works like the docs site assistant
 * (fossorial/docs `components/ai/ask-ai.tsx`). Answers come from
 * `POST /ai-assistant/chat`. The panel also links to the email support form
 * for when a person is needed.
 *
 * The panel is non-modal on purpose (not a Credenza), so the user can keep
 * following the steps in the dashboard. It can be minimized to a small pill
 * in the corner when it's in the way; the conversation is kept.
 */

// keep in sync with the limits in server/private/routers/misc/askAiAssistant.ts
const MAX_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 4_000;

type Mode = "closed" | "open" | "minimized";
type View = "chat" | "email";
type Chat = ReturnType<typeof useChat<UIMessage>>;

const iconButton =
    "inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-50";
const pill =
    "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border bg-muted px-3 text-xs font-semibold text-secondary-foreground transition-colors hover:bg-accent disabled:cursor-default disabled:opacity-50";
const brandButton =
    "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full border border-[oklch(0.58_0.19_41.93)] bg-[linear-gradient(180deg,oklch(0.72_0.18_45)_0%,var(--primary)_100%)] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_2px_8px_-2px_rgba(243,107,33,0.35)] transition-[filter] hover:brightness-[1.06]";

/** the docs assistant's icon (Hugeicons "AI magic"), inlined to match it exactly */
function AiMagicIcon({ className }: { className?: string }) {
    return (
        <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
            className={className}
        >
            <path d="M9.85267 4.8654L8.7579 8.69741C8.47317 9.69406 7.69412 10.4731 6.69747 10.7579L2.86538 11.8528C2.35315 11.9991 2 12.4673 2 13C2 13.5327 2.35315 14.0009 2.86538 14.1472L6.69747 15.2421C7.69412 15.5269 8.47317 16.3059 8.7579 17.3026L9.85267 21.1346C9.99902 21.6468 10.4672 22 10.9999 22C11.5327 22 12.0008 21.6469 12.1472 21.1347L13.2422 17.3025C13.527 16.3059 14.306 15.5269 15.3026 15.2421L19.1346 14.1473C19.6468 14.0009 20 13.5327 20 13C20 12.4673 19.6468 11.9991 19.1346 11.8527L15.3026 10.7579C14.306 10.4731 13.527 9.69411 13.2422 8.69753L12.1472 4.86535C12.0008 4.35313 11.5327 4 10.9999 4C10.4672 4 9.99902 4.35316 9.85267 4.8654Z" />
            <path d="M19.5 2.9375V4.5M19.5 4.5V6.0625M19.5 4.5H18.25M19.5 4.5H20.75M22 4.5L20.9156 4.13852C20.4179 3.97263 20.0274 3.58211 19.8615 3.08443L19.5 2L19.1385 3.08443C18.9726 3.58211 18.5821 3.97263 18.0844 4.13852L17 4.5L18.0844 4.86148C18.5821 5.02737 18.9726 5.41789 19.1385 5.91557L19.5 7L19.8615 5.91557C20.0274 5.41789 20.4179 5.02737 20.9156 4.86148L22 4.5Z" />
        </svg>
    );
}

type SidebarAskAiButtonProps = {
    isCollapsed: boolean;
};

export function SidebarAskAiButton({ isCollapsed }: SidebarAskAiButtonProps) {
    const [mode, setMode] = useState<Mode>("closed");
    const [mounted, setMounted] = useState(false);
    const t = useTranslations();

    useEffect(() => setMounted(true), []);

    const open = () => setMode("open");

    const trigger = isCollapsed ? (
        <TooltipProvider>
            <Tooltip>
                <TooltipTrigger asChild>
                    <Button
                        size="icon"
                        className="w-8 h-8"
                        variant="outline"
                        aria-label={t("askAiSidebarButton")}
                        aria-expanded={mode === "open"}
                        onClick={open}
                    >
                        <MessageCircle className="h-4 w-4" />
                    </Button>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={8}>
                    <p>{t("askAiSidebarButton")}</p>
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
            <MessageCircle className="h-4 w-4" />
            {t("askAiSidebarButton")}
        </Button>
    );

    return (
        <>
            {trigger}
            {mounted &&
                createPortal(
                    <AskAi mode={mode} setMode={setMode} />,
                    document.body
                )}
        </>
    );
}

/** owns the conversation, so it survives minimizing and closing the panel */
function AskAi({
    mode,
    setMode
}: {
    mode: Mode;
    setMode: (mode: Mode) => void;
}) {
    const { env } = useEnvContext();
    const [view, setView] = useState<View>("chat");
    const [input, setInput] = useState("");

    const [transport] = useState(() => {
        const { baseURL } = resolveClientApiBaseUrl({
            env,
            windowLocation: window.location
        });
        return new DefaultChatTransport<UIMessage>({
            api: `${baseURL}/ai-assistant/chat`,
            credentials: "include",
            headers: { "X-CSRF-Token": "x-csrf-protection" },
            // only the text of the conversation is sent; the server ignores
            // tool calls from the browser
            prepareSendMessagesRequest: ({ messages }) => ({
                body: {
                    messages: messages.slice(-MAX_MESSAGES).map((m) => ({
                        role: m.role,
                        parts: m.parts.filter((p) => p.type === "text")
                    })),
                    path: window.location.pathname
                }
            })
        });
    });
    const chat = useChat({ id: "ask-pangolin-ai", transport });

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

    if (mode === "minimized") {
        return (
            <MinimizedPill
                chat={chat}
                onRestore={() => setMode("open")}
                onClose={() => setMode("closed")}
            />
        );
    }
    if (mode === "closed") return null;

    return (
        <AskAiPanel
            chat={chat}
            view={view}
            setView={setView}
            input={input}
            setInput={setInput}
            onMinimize={() => setMode("minimized")}
            onClose={() => setMode("closed")}
        />
    );
}

function AskAiPanel({
    chat,
    view,
    setView,
    input,
    setInput,
    onMinimize,
    onClose
}: {
    chat: Chat;
    view: View;
    setView: (view: View) => void;
    input: string;
    setInput: (value: string) => void;
    onMinimize: () => void;
    onClose: () => void;
}) {
    const t = useTranslations();

    return (
        <div
            role="dialog"
            aria-modal={false}
            aria-label={t("askAiTitle")}
            className={cn(
                "fixed z-50 flex flex-col overflow-hidden rounded-2xl border bg-card text-card-foreground",
                "shadow-[0_24px_64px_-16px_rgba(32,24,16,0.28),0_2px_6px_rgba(0,0,0,0.04)]",
                "animate-[ask-ai-in_200ms_var(--ease-brand)]",
                // phones: an overlay card; larger screens: floating on the right
                "inset-x-2 top-4 bottom-2",
                "sm:inset-x-auto sm:top-4 sm:right-4 sm:bottom-4 sm:w-[440px] xl:w-[480px]"
            )}
        >
            <div className="flex items-start gap-1 border-b bg-soft px-4 py-3">
                <div className="flex-1 pr-1">
                    <p className="flex items-center gap-1.5 text-sm font-bold">
                        <AiMagicIcon className="size-4 text-primary" />
                        {t("askAiTitle")}
                    </p>
                    <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
                        {t("askAiDisclaimer")}
                    </p>
                </div>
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
                        <div className="rounded-xl border bg-background shadow-[0_1px_2px_rgba(32,32,32,0.04)] transition-[border-color,box-shadow] focus-within:border-faint focus-within:shadow-[0_4px_16px_rgba(32,32,32,0.08)]">
                            <ChatInput
                                chat={chat}
                                input={input}
                                setInput={setInput}
                            />
                            <InputActions chat={chat} />
                        </div>
                        <EmailSupportCallout onClick={() => setView("email")} />
                    </div>
                </>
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
            aria-label={t("askAiTitle")}
            className="fixed right-4 bottom-4 z-50 flex animate-[ask-ai-in_200ms_var(--ease-brand)] items-center gap-1 rounded-full border bg-background py-1.5 pr-1.5 pl-2 shadow-[0_4px_12px_rgba(32,32,32,0.06)]"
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
                        <AiMagicIcon className="size-4" />
                    )}
                </span>
                <span className="truncate font-medium">
                    {busy ? t("askAiAnswering") : t("askAiTitle")}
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
                className={cn(brandButton, "size-8")}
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
    const busy = isBusy(chat.status);

    if (chat.messages.length === 0) return null;

    return (
        <div className="flex items-center gap-1.5 px-2 pb-2">
            {!busy && chat.messages.at(-1)?.role === "assistant" && (
                <button
                    type="button"
                    className={pill}
                    onClick={() => void chat.regenerate()}
                >
                    <RotateCcw className="size-3.5" />
                    {t("askAiRetry")}
                </button>
            )}
            <button
                type="button"
                className={pill}
                disabled={busy}
                onClick={() => chat.setMessages([])}
            >
                {t("askAiClearChat")}
            </button>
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
                        disabled={busy}
                        className={cn(
                            field,
                            "resize-none overflow-y-auto bg-transparent placeholder:text-faint focus-visible:outline-none"
                        )}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={(e) => {
                            // keyCode 229: IME composition in Safari
                            if (e.nativeEvent.isComposing || e.keyCode === 229)
                                return;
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
                        className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary text-white transition-colors disabled:cursor-default disabled:bg-muted disabled:text-faint"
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

    const suggestions = [
        t("askAiSuggestion1"),
        t("askAiSuggestion2"),
        t("askAiSuggestion3"),
        t("askAiSuggestion4")
    ];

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
                        {t("askAiEmptyDescription")}
                    </p>
                    {suggestions.map((q) => (
                        <button
                            key={q}
                            type="button"
                            className="cursor-pointer rounded-xl border bg-card px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-soft"
                            onClick={() => void chat.sendMessage({ text: q })}
                        >
                            {q}
                        </button>
                    ))}
                </div>
            ) : (
                <div className="flex flex-col gap-5 px-4">
                    {messages.map((message) => (
                        <Message key={message.id} message={message} />
                    ))}
                    {chat.status === "submitted" &&
                        messages.at(-1)?.role === "user" && (
                            <p className="flex items-center gap-2 text-sm text-muted-foreground">
                                <Loader2 className="size-4 animate-spin" />
                                {t("askAiThinking")}
                            </p>
                        )}
                    {chat.error && (
                        <div className="rounded-lg border bg-soft p-3">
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
    input?: { query?: string; path?: string };
};

function Message({ message }: { message: UIMessage }) {
    const t = useTranslations();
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
            <div className="ml-8 self-end whitespace-pre-wrap rounded-2xl rounded-br-md bg-soft px-3 py-2 text-sm">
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
        </div>
    );
}

function ToolActivity({ part }: { part: ToolPart }) {
    const t = useTranslations();
    const name = part.toolName ?? part.type.slice("tool-".length);
    const done = part.state === "output-available";
    const failed =
        part.state === "output-error" || part.state === "output-denied";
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

    const Icon = name.startsWith("search") ? Search : FileText;

    return (
        <div className="flex min-w-0 items-center gap-2 rounded-lg border bg-soft px-2 py-1.5 text-xs text-muted-foreground">
            {done || failed ? (
                <Icon className="size-3.5 shrink-0" />
            ) : (
                <Loader2 className="size-3.5 shrink-0 animate-spin" />
            )}
            <p className={cn("truncate", failed && "text-destructive")}>
                {failed ? t("askAiToolFailed") : label}
            </p>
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
