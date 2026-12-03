import { test } from "node:test";
import assert from "node:assert/strict";
import { bannedEmailCandidates } from "./bannedEmailsMatch";

test("bannedEmailCandidates", () => {
    const c = bannedEmailCandidates("Bad+Tag@Mail.Evil.example");
    for (const expected of [
        "bad+tag@mail.evil.example",
        "bad@mail.evil.example",
        "@mail.evil.example",
        "@evil.example"
    ]) {
        assert.equal(c.includes(expected), true, `includes ${expected}`);
    }
    assert.equal(c.includes("@example"), false, "never bans a whole TLD");
    assert.equal(
        bannedEmailCandidates("plain@euploading.com").sort().join(","),
        ["@euploading.com", "plain@euploading.com"].sort().join(","),
        "plain address"
    );
    assert.equal(
        bannedEmailCandidates("not-an-email").join(","),
        "not-an-email",
        "no domain"
    );
});
