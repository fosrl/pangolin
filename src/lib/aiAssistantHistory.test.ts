import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { UIMessage } from "ai";
import {
    MAX_CHATS,
    chatTitle,
    deleteChat,
    listChats,
    loadChat,
    loadCurrentChat,
    saveChat
} from "./aiAssistantHistory";

/** an in-memory localStorage, optionally with a size limit */
function memoryStore(limitChars = Infinity) {
    const data = new Map<string, string>();
    return {
        data,
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => {
            let size = v.length;
            for (const [key, value] of data) {
                if (key !== k) size += value.length;
            }
            if (size > limitChars) throw new Error("QuotaExceededError");
            data.set(k, v);
        },
        removeItem: (k: string) => void data.delete(k)
    };
}

const ask = (text: string, id = text): UIMessage => ({
    id,
    role: "user",
    parts: [{ type: "text", text }]
});
const answer = (text: string): UIMessage => ({
    id: `a-${text}`,
    role: "assistant",
    parts: [{ type: "text", text }]
});

describe("assistant chat history", () => {
    test("keeps every chat, newest first, and reopens the last one", () => {
        const store = memoryStore();
        saveChat(store, "u1", { threadId: "t1", messages: [ask("first?")] }, 1);
        saveChat(
            store,
            "u1",
            { threadId: "t2", messages: [ask("second?")] },
            2
        );
        saveChat(
            store,
            "u1",
            { threadId: "t1", messages: [ask("first?"), answer("yes")] },
            3
        );

        assert.deepEqual(
            listChats(store, "u1").map((c) => [
                c.threadId,
                c.title,
                c.updatedAt
            ]),
            [
                ["t1", "first?", 3],
                ["t2", "second?", 2]
            ]
        );
        assert.equal(loadCurrentChat(store, "u1")?.threadId, "t1");
        assert.equal(loadChat(store, "u1", "t2")?.messages.length, 1);
        // other users' chats are separate
        assert.deepEqual(listChats(store, "u2"), []);
    });

    test("an empty chat isn't kept", () => {
        const store = memoryStore();
        saveChat(store, "u1", { threadId: "t1", messages: [] });
        assert.deepEqual(listChats(store, "u1"), []);
    });

    test("deleting a chat removes it and its messages", () => {
        const store = memoryStore();
        saveChat(store, "u1", { threadId: "t1", messages: [ask("a")] });
        deleteChat(store, "u1", "t1");
        assert.deepEqual(listChats(store, "u1"), []);
        assert.equal(loadChat(store, "u1", "t1"), null);
        assert.equal(loadCurrentChat(store, "u1"), null);
    });

    test("keeps at most MAX_CHATS, dropping the oldest", () => {
        const store = memoryStore();
        for (let i = 0; i <= MAX_CHATS; i++) {
            saveChat(
                store,
                "u1",
                { threadId: `t${i}`, messages: [ask(`q${i}`)] },
                i
            );
        }
        const chats = listChats(store, "u1");
        assert.equal(chats.length, MAX_CHATS);
        assert.equal(chats.at(-1)?.threadId, "t1");
        assert.equal(loadChat(store, "u1", "t0"), null);
    });

    test("when storage is full, older chats make room", () => {
        const store = memoryStore(3000);
        const long = "x".repeat(800);
        for (let i = 0; i < 5; i++) {
            saveChat(
                store,
                "u1",
                { threadId: `t${i}`, messages: [ask(`${i}${long}`)] },
                i
            );
        }
        const chats = listChats(store, "u1");
        assert.equal(chats[0].threadId, "t4");
        assert.ok(loadChat(store, "u1", "t4"));
        assert.ok(chats.length < 5);
    });

    test("the conversation kept before history becomes its first entry", () => {
        const store = memoryStore();
        store.setItem(
            "pangolin-ai-chat:u1",
            JSON.stringify({ threadId: "old", messages: [ask("from before")] })
        );
        assert.deepEqual(
            listChats(store, "u1").map((c) => c.title),
            ["from before"]
        );
        assert.equal(store.getItem("pangolin-ai-chat:u1"), null);
        assert.equal(loadCurrentChat(store, "u1")?.threadId, "old");
    });

    test("the title is the first question, shortened", () => {
        assert.equal(
            chatTitle([ask("  how do   I add a site? ")]),
            "how do I add a site?"
        );
        assert.equal(chatTitle([ask("a".repeat(200))]).length, 80);
        assert.equal(chatTitle([]), "");
    });
});
