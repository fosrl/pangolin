import { test } from "node:test";
import assert from "node:assert/strict";
import { negotiateErrorPageFormat, renderErrorData } from "./format";

test("negotiateErrorPageFormat picks the format from Accept", () => {
    const cases: [string | undefined, string][] = [
        [undefined, "html"],
        ["", "html"],
        ["*/*", "html"],
        ["image/png", "html"],
        [
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "html"
        ],
        ["application/json", "json"],
        ["Application/JSON; charset=utf-8", "json"],
        ["application/json, text/plain, */*", "json"],
        ["application/problem+json", "problem"],
        ["application/xml", "xml"],
        ["text/xml", "xml"],
        ["text/plain", "text"],
        ["text/html;q=0.5, application/json;q=0.9", "json"],
        ["text/html;q=0, */*", "json"],
        ["application/json;q=0", "html"]
    ];
    for (const [accept, expected] of cases) {
        assert.equal(negotiateErrorPageFormat(accept), expected, accept);
    }
});

test("renderErrorData renders each format", () => {
    assert.deepEqual(JSON.parse(renderErrorData(503, "json").body), {
        error: true,
        code: 503,
        message: "Service Unavailable",
        description: "The server is temporarily overloaded or down"
    });
    assert.deepEqual(JSON.parse(renderErrorData(408, "problem").body), {
        type: "about:blank",
        title: "Request Timeout",
        status: 408
    });
    assert.match(renderErrorData(502, "xml").body, /<code>502<\/code>/);
    assert.match(renderErrorData(504, "text").body, /^504 Gateway Timeout\n/);
});
