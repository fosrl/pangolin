import { test } from "node:test";
import assert from "node:assert/strict";
import { hashPassword } from "@server/auth/password";
import { authSecretChanged } from "./authSecret";

test("a secret that still matches is left in place", async () => {
    const storedHash = await hashPassword("123456");
    assert.equal(await authSecretChanged("123456", storedHash), false);
});

test("a different secret is replaced", async () => {
    const storedHash = await hashPassword("123456");
    assert.equal(await authSecretChanged("654321", storedHash), true);
});

test("adding or removing a secret counts as a change", async () => {
    const storedHash = await hashPassword("123456");
    assert.equal(await authSecretChanged(undefined, undefined), false);
    assert.equal(await authSecretChanged("123456", undefined), true);
    assert.equal(await authSecretChanged(undefined, storedHash), true);
});

test("a stored hash that cannot be read is replaced", async () => {
    assert.equal(await authSecretChanged("123456", "not-a-hash"), true);
});
