import { test } from "node:test";
import assert from "node:assert/strict";
import { fillBlockPageText, parseBlockedDomain } from "./dnsBlockPage";

test("parseBlockedDomain", () => {
    assert.equal(
        parseBlockedDomain("WWW.Instagram.com."),
        "www.instagram.com",
        "Domains are lowercased and lose a trailing dot"
    );
    assert.equal(
        parseBlockedDomain("instagram.com"),
        "instagram.com",
        "A plain domain is accepted"
    );
    assert.equal(
        parseBlockedDomain("<script>alert(1)</script>.com"),
        null,
        "Markup is rejected"
    );
    assert.equal(
        parseBlockedDomain("instagram.com is blocked, call 555-0100"),
        null,
        "Free text is rejected"
    );
    assert.equal(
        parseBlockedDomain("localhost"),
        null,
        "A single label is rejected"
    );
    assert.equal(
        parseBlockedDomain(["a.com", "b.com"]),
        null,
        "Repeated params are rejected"
    );
    assert.equal(
        parseBlockedDomain(undefined),
        null,
        "A missing param is null"
    );
    assert.equal(
        parseBlockedDomain(`${"a".repeat(64)}.com`),
        null,
        "Labels longer than 63 characters are rejected"
    );
});

test("fillBlockPageText", () => {
    const vars = { domain: "instagram.com", orgName: "Acme" };
    assert.equal(
        fillBlockPageText("{{domain}} is blocked by {{ orgName }}.", vars),
        "instagram.com is blocked by Acme.",
        "Both placeholders are filled, with or without inner spaces"
    );
    assert.equal(
        fillBlockPageText("{{unknown}} {domain}", vars),
        "{{unknown}} {domain}",
        "Other braces are left alone"
    );
});
