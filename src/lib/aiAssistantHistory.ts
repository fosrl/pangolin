import type { UIMessage } from "ai";

/**
 * The assistant's past conversations, kept in the browser (localStorage) for
 * each user: one entry per chat plus an index of them, newest first. Nothing
 * here goes to the server. Every function takes the storage so tests can pass
 * their own.
 */

export type SavedChat = {
    threadId: string;
    messages: UIMessage[];
};

export type ChatSummary = {
    threadId: string;
    /** the first question, shortened */
    title: string;
    /** epoch ms of the last change */
    updatedAt: number;
};

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** chats kept per user; the oldest go first */
export const MAX_CHATS = 30;
/** messages kept per chat (the server takes no more per request) */
export const MAX_CHAT_MESSAGES = 40;
// localStorage holds a few MB per site; long tool results can be large
const MAX_CHAT_CHARS = 1_000_000;
const MAX_TITLE = 80;

const indexKey = (userId: string) => `pangolin-ai-chats:${userId}`;
const chatKey = (userId: string, threadId: string) =>
    `pangolin-ai-chat:${userId}:${threadId}`;
const currentKey = (userId: string) => `pangolin-ai-chat-current:${userId}`;
// before history: the one conversation, under the user's id alone
const legacyKey = (userId: string) => `pangolin-ai-chat:${userId}`;

function readJson<T>(store: Store, key: string): T | null {
    try {
        const raw = store.getItem(key);
        return raw ? (JSON.parse(raw) as T) : null;
    } catch {
        return null;
    }
}

/** the first question of a chat, for the history list */
export function chatTitle(messages: UIMessage[]): string {
    const first = messages.find((m) => m.role === "user");
    const text = (first?.parts ?? [])
        .map((p) => (p.type === "text" ? p.text : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
    return text.length > MAX_TITLE
        ? `${text.slice(0, MAX_TITLE - 1).trimEnd()}…`
        : text;
}

/** past chats, newest first */
export function listChats(store: Store, userId: string): ChatSummary[] {
    migrateLegacyChat(store, userId);
    const index = readJson<ChatSummary[]>(store, indexKey(userId));
    return Array.isArray(index) ? index : [];
}

export function loadChat(
    store: Store,
    userId: string,
    threadId: string
): SavedChat | null {
    const saved = readJson<SavedChat>(store, chatKey(userId, threadId));
    return saved && Array.isArray(saved.messages) ? saved : null;
}

/** the chat that was open last, if it's still kept */
export function loadCurrentChat(
    store: Store,
    userId: string
): SavedChat | null {
    migrateLegacyChat(store, userId);
    const threadId = store.getItem(currentKey(userId));
    return threadId ? loadChat(store, userId, threadId) : null;
}

export function setCurrentChat(
    store: Store,
    userId: string,
    threadId: string
): void {
    try {
        store.setItem(currentKey(userId), threadId);
    } catch {
        // storage blocked: the latest chat just won't reopen
    }
}

/**
 * Keeps a chat (its latest messages, as many as fit) and moves it to the top
 * of the history. An empty chat isn't kept. When storage is full, the oldest
 * other chats make room.
 */
export function saveChat(
    store: Store,
    userId: string,
    chat: SavedChat,
    now = Date.now()
): void {
    let messages = chat.messages.slice(-MAX_CHAT_MESSAGES);
    if (messages.length === 0) return;
    let raw = JSON.stringify({ threadId: chat.threadId, messages });
    // drop the oldest turns until it fits
    while (raw.length > MAX_CHAT_CHARS && messages.length > 1) {
        messages = messages.slice(1);
        raw = JSON.stringify({ threadId: chat.threadId, messages });
    }

    const others = listChats(store, userId).filter(
        (c) => c.threadId !== chat.threadId
    );
    const entry: ChatSummary = {
        threadId: chat.threadId,
        // the title stays the first question even once it's trimmed away
        title:
            listChats(store, userId).find((c) => c.threadId === chat.threadId)
                ?.title || chatTitle(messages),
        updatedAt: now
    };
    const index = [entry, ...others];
    for (const old of index.splice(MAX_CHATS)) {
        store.removeItem(chatKey(userId, old.threadId));
    }

    // when it doesn't fit, drop the oldest other chats and try again
    for (;;) {
        try {
            store.setItem(chatKey(userId, chat.threadId), raw);
            store.setItem(indexKey(userId), JSON.stringify(index));
            store.setItem(currentKey(userId), chat.threadId);
            return;
        } catch {
            const oldest = index.length > 1 ? index.pop() : undefined;
            if (!oldest) return; // storage blocked: the chat just isn't kept
            store.removeItem(chatKey(userId, oldest.threadId));
        }
    }
}

export function deleteChat(
    store: Store,
    userId: string,
    threadId: string
): void {
    try {
        store.removeItem(chatKey(userId, threadId));
        const index = listChats(store, userId).filter(
            (c) => c.threadId !== threadId
        );
        store.setItem(indexKey(userId), JSON.stringify(index));
        if (store.getItem(currentKey(userId)) === threadId) {
            store.removeItem(currentKey(userId));
        }
    } catch {
        // storage blocked
    }
}

/** the single conversation kept before history becomes its first entry */
function migrateLegacyChat(store: Store, userId: string): void {
    let legacy: SavedChat | null;
    try {
        legacy = readJson<SavedChat>(store, legacyKey(userId));
        if (!legacy) return;
        store.removeItem(legacyKey(userId));
    } catch {
        return;
    }
    if (!legacy.threadId || !Array.isArray(legacy.messages)) return;
    saveChat(store, userId, legacy);
}
