import express, { type RequestHandler } from "express";

// Request bodies are small except for a few endpoints that take pasted text,
// such as custom DNS lists of up to 500k domains. Those get a larger limit;
// everything else keeps express's 100kb default.
const LARGE_BODY_LIMIT = "26mb";
const LARGE_BODY_PATHS = [/\/org\/[^/]+\/dns-block-list(\/\d+)?\/?$/];

export function jsonBodyParser(): RequestHandler {
    const normal = express.json();
    const large = express.json({ limit: LARGE_BODY_LIMIT });
    return (req, res, next) =>
        LARGE_BODY_PATHS.some((re) => re.test(req.path))
            ? large(req, res, next)
            : normal(req, res, next);
}
