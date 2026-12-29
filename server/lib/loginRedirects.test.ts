import { test } from "node:test";
import assert from "node:assert/strict";
import {
    MAX_LOGIN_REDIRECTS,
    decideLoginRedirect,
    renderLoginLinkPage
} from "./loginRedirects";

const WINDOW_MS = 10 * 60 * 1000;
const page = { method: "GET", headers: { Accept: "text/html,*/*;q=0.8" } };
const background = { method: "GET", headers: { Accept: "*/*" } };

test("decideLoginRedirect denies writes that are not form submissions", () => {
    const now = WINDOW_MS;
    const decide = (method: string, headers?: Record<string, string>) =>
        decideLoginRedirect({ method, headers }, "192.0.2.1", 1, now);

    assert.equal(decide("POST"), "deny");
    assert.equal(decide("POST", { "User-Agent": "promtail/3.0" }), "deny");
    assert.equal(
        decide("POST", { Accept: "text/html", "Sec-Fetch-Mode": "cors" }),
        "deny"
    );
    assert.equal(decide("POST", { "Sec-Fetch-Mode": "navigate" }), "redirect");
    assert.equal(decide("POST", { Accept: "text/html" }), "redirect");
    assert.equal(decide("HEAD"), "redirect");
});

test("decideLoginRedirect limits each client, resource and kind of request", () => {
    const now = 3 * WINDOW_MS;
    for (let i = 0; i < MAX_LOGIN_REDIRECTS; i++) {
        assert.equal(
            decideLoginRedirect(background, "192.0.2.1", 1, now),
            "redirect"
        );
    }
    assert.equal(decideLoginRedirect(background, "192.0.2.1", 1, now), "deny");
    assert.equal(
        decideLoginRedirect(background, "192.0.2.2", 1, now),
        "redirect"
    );
    assert.equal(
        decideLoginRedirect(background, "192.0.2.1", 2, now),
        "redirect"
    );

    // page loads have their own allowance, and end in a link to the login
    for (let i = 0; i < MAX_LOGIN_REDIRECTS; i++) {
        assert.equal(
            decideLoginRedirect(page, "192.0.2.1", 1, now),
            "redirect"
        );
    }
    assert.equal(decideLoginRedirect(page, "192.0.2.1", 1, now), "link");

    assert.equal(
        decideLoginRedirect(background, "192.0.2.1", 1, now + WINDOW_MS),
        "redirect"
    );
});

test("renderLoginLinkPage escapes the login URL", () => {
    const html = renderLoginLinkPage(
        'https://auth.example.com/?a=1&b="><script>'
    );
    assert.ok(
        html.includes(
            'href="https://auth.example.com/?a=1&amp;b=&quot;&gt;&lt;script&gt;"'
        )
    );
});
