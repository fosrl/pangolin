import { test } from "node:test";
import assert from "node:assert/strict";
import { checkGerbilSecret } from "./gerbilAuth";

const secret = "a-shared-secret-for-tests";

test("checkGerbilSecret accepts only the configured secret", () => {
    assert.equal(checkGerbilSecret(secret, secret), "authenticated");
    assert.equal(checkGerbilSecret(secret, secret + "x"), "rejected");
    assert.equal(checkGerbilSecret(secret, "short"), "rejected");
    assert.equal(checkGerbilSecret(secret, [secret, secret]), "rejected");
});

test("checkGerbilSecret leaves a caller without a secret unauthenticated", () => {
    assert.equal(checkGerbilSecret(secret, undefined), "unauthenticated");
    assert.equal(checkGerbilSecret(secret, ""), "unauthenticated");
    assert.equal(checkGerbilSecret(undefined, undefined), "unauthenticated");
});

test("checkGerbilSecret rejects a secret when none is configured", () => {
    assert.equal(checkGerbilSecret(undefined, secret), "rejected");
    assert.equal(checkGerbilSecret("", secret), "rejected");
});
