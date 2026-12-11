import { findUnusedAcmeCerts, removeAcmeCerts } from "./acmePrune";
import type { AcmeJsonFile } from "./acmePrune";
import { test } from "node:test";
import assert from "node:assert/strict";

function cert(main: string, sans?: string[]) {
    return {
        domain: { main, ...(sans ? { sans } : {}) },
        certificate: "c",
        key: "k",
        Store: "default"
    };
}

const acme: AcmeJsonFile = {
    letsencrypt: {
        Account: { Email: "admin@example.com" },
        Certificates: [
            cert("app.example.com"),
            cert("old.example.com"),
            cert("*.example.com"),
            cert("*.unused.org"),
            cert("pangolin.example.com"),
            cert("multi.example.com", ["gone.example.com"])
        ]
    },
    other: {
        Certificates: [cert("old.example.com"), cert("deep.a.example.net")]
    }
};

const used = [
    "app.example.com",
    "example.com",
    "pangolin.example.com",
    "gone.example.com"
];

test("reports only certificates with no used name", () => {
    const unused = findUnusedAcmeCerts(acme, used);
    assert.deepEqual(unused, [
        { resolver: "letsencrypt", names: ["old.example.com"] },
        { resolver: "letsencrypt", names: ["*.unused.org"] },
        { resolver: "other", names: ["old.example.com"] },
        { resolver: "other", names: ["deep.a.example.net"] }
    ]);
});

test("keeps a wildcard that covers a used host one level below", () => {
    const unused = findUnusedAcmeCerts(
        { r: { Certificates: [cert("*.example.net")] } },
        ["app.example.net"]
    );
    assert.deepEqual(unused, []);
});

test("a wildcard does not cover hosts two levels below", () => {
    const unused = findUnusedAcmeCerts(
        { r: { Certificates: [cert("*.example.net")] } },
        ["a.b.example.net"]
    );
    assert.equal(unused.length, 1);
});

test("matching ignores case and whitespace", () => {
    const unused = findUnusedAcmeCerts(
        { r: { Certificates: [cert("App.Example.com ")] } },
        ["app.example.COM"]
    );
    assert.deepEqual(unused, []);
});

test("certificates without a name are never reported", () => {
    const unused = findUnusedAcmeCerts(
        { r: { Certificates: [{ certificate: "c" }] } },
        []
    );
    assert.deepEqual(unused, []);
});

test("handles empty and malformed resolvers", () => {
    assert.deepEqual(findUnusedAcmeCerts({}, used), []);
    assert.deepEqual(
        findUnusedAcmeCerts({ a: null, b: { Certificates: null } }, used),
        []
    );
});

test("removeAcmeCerts drops only the reported certificates", () => {
    const unused = findUnusedAcmeCerts(acme, used);
    const pruned = removeAcmeCerts(acme, unused);

    assert.deepEqual(
        pruned.letsencrypt?.Certificates?.map((c) => c.domain?.main),
        [
            "app.example.com",
            "*.example.com",
            "pangolin.example.com",
            "multi.example.com"
        ]
    );
    assert.deepEqual(pruned.other?.Certificates, []);
    assert.deepEqual(pruned.letsencrypt?.Account, {
        Email: "admin@example.com"
    });
    // The input is not changed
    assert.equal(acme.letsencrypt?.Certificates?.length, 6);
});
