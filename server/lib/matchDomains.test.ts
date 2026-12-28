import {
    compactMatchDomain,
    matchDomainPattern,
    parseMatchDomainEntries,
    toMatchDomainRoute
} from "./matchDomains";
import { test } from "node:test";
import assert from "node:assert/strict";

test("parses the older string-only format", () => {
    assert.deepEqual(
        parseMatchDomainEntries('["*.a.internal","*.b.internal"]'),
        ["*.a.internal", "*.b.internal"]
    );
});

test("parses strings and objects together, keeping plain objects as strings", () => {
    assert.deepEqual(
        parseMatchDomainEntries(
            JSON.stringify([
                "*.a.internal",
                {
                    domain: "*.corp.internal",
                    servers: ["10.0.0.53"],
                    tunnel: true
                },
                { domain: "*.plain.internal", servers: [] },
                { domain: "*.lan", tunnel: false }
            ])
        ),
        [
            "*.a.internal",
            { domain: "*.corp.internal", servers: ["10.0.0.53"], tunnel: true },
            "*.plain.internal",
            { domain: "*.lan", tunnel: false }
        ]
    );
});

test("skips malformed entries and treats an empty list as unset", () => {
    assert.deepEqual(
        parseMatchDomainEntries(
            JSON.stringify(["", 42, null, { servers: ["10.0.0.1"] }, "*.ok"])
        ),
        ["*.ok"]
    );
    assert.equal(parseMatchDomainEntries("[]"), undefined);
    assert.equal(parseMatchDomainEntries("not json"), undefined);
    assert.equal(parseMatchDomainEntries(null), undefined);
});

test("converts entries for clients", () => {
    const entry = {
        domain: "*.corp.internal",
        servers: ["10.0.0.53"],
        tunnel: true
    };
    assert.equal(matchDomainPattern("*.a.internal"), "*.a.internal");
    assert.equal(matchDomainPattern(entry), "*.corp.internal");
    assert.deepEqual(toMatchDomainRoute("*.a.internal"), {
        domain: "*.a.internal"
    });
    assert.deepEqual(toMatchDomainRoute(entry), entry);
    assert.equal(
        compactMatchDomain({ domain: "*.a.internal" }),
        "*.a.internal"
    );
});
