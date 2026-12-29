import express, { type RequestHandler } from "express";

// Request bodies are small except for a few endpoints that take pasted text,
// such as custom DNS lists of several hundred thousand domains. Those get a larger limit;
// everything else keeps express's 100kb default.
const LARGE_BODY_LIMIT = "26mb";
const LARGE_BODY_PATHS = [/\/org\/[^/]+\/dns-block-list(\/\d+)?\/?$/];
// the AI assistant's conversation, tool results included
const CHAT_BODY_LIMIT = "2mb";
const CHAT_BODY_PATHS = [/\/ai-assistant\/chat\/?$/];

export function jsonBodyParser(): RequestHandler {
    const normal = express.json();
    const large = express.json({ limit: LARGE_BODY_LIMIT });
    const chat = express.json({ limit: CHAT_BODY_LIMIT });
    return (req, res, next) => {
        if (LARGE_BODY_PATHS.some((re) => re.test(req.path))) {
            return large(req, res, next);
        }
        if (CHAT_BODY_PATHS.some((re) => re.test(req.path))) {
            return chat(req, res, next);
        }
        return normal(req, res, next);
    };
}
