import assert from "node:assert/strict";
import { test } from "node:test";
import { AuthSchema } from "./types";

test("omitted SSO access lists stay unset when updating resource auth", () => {
    const auth = AuthSchema.parse({ "sso-enabled": true, "auto-login-idp": 1 });
    assert.equal(auth["sso-roles"], undefined);
    assert.equal(auth["sso-users"], undefined);
});

test("resource auth preserves explicit SSO lists independently", () => {
    const roles = AuthSchema.parse({ "sso-roles": [] });
    assert.deepEqual(roles["sso-roles"], []);
    assert.equal(roles["sso-users"], undefined);

    const users = AuthSchema.parse({ "sso-users": [] });
    assert.deepEqual(users["sso-users"], []);
    assert.equal(users["sso-roles"], undefined);

    assert.equal(
        AuthSchema.safeParse({ "sso-roles": ["Admin"] }).success,
        false
    );
});
