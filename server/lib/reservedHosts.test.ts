import { test } from "node:test";
import assert from "node:assert/strict";
import { hostCovers } from "./reservedHosts";

test("hostCovers", () => {
    const cases: [string, string, boolean][] = [
        ["app.example.com", "app.example.com", true],
        ["App.Example.com", "app.example.com", true],
        ["app.example.com", "other.example.com", false],
        ["*.example.com", "app.example.com", true],
        ["*.example.com", "example.com", false],
        ["*.example.com", "a.b.example.com", false],
        ["*.example.com", "app.example.org", false],
        ["*.example.com", "evilexample.com", false],
        ["*.app.example.com", "app.example.com", false]
    ];
    for (const [host, candidate, expected] of cases) {
        assert.equal(
            hostCovers(host, candidate),
            expected,
            `${host} covers ${candidate}`
        );
    }
});
