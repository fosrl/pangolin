import { test } from "node:test";
import assert from "node:assert/strict";
import { applyInlinePolicyFields } from "./inlinePolicyFields";

test("applyInlinePolicyFields", () => {
    const resource = {
        resourceId: 1,
        name: "dashboard",
        sso: null,
        emailWhitelistEnabled: null,
        applyRules: null,
        skipToIdpId: null
    } as any;

    const enabledPolicy = {
        sso: true,
        emailWhitelistEnabled: true,
        applyRules: true,
        idpId: 42
    };

    const enabledResult = applyInlinePolicyFields(resource, enabledPolicy);
    assert.equal(enabledResult.sso, true, "sso should mirror policy true");
    assert.equal(
        enabledResult.emailWhitelistEnabled,
        true,
        "email whitelist should mirror policy true"
    );
    assert.equal(
        enabledResult.applyRules,
        true,
        "applyRules should mirror policy true"
    );
    assert.equal(
        enabledResult.skipToIdpId,
        42,
        "skipToIdpId should use policy idpId"
    );

    const disabledPolicy = {
        sso: false,
        emailWhitelistEnabled: false,
        applyRules: false,
        idpId: null
    };

    const disabledResult = applyInlinePolicyFields(resource, disabledPolicy);
    assert.equal(disabledResult.sso, false, "sso false must not become null");
    assert.equal(
        disabledResult.emailWhitelistEnabled,
        false,
        "email whitelist false must not become null"
    );
    assert.equal(
        disabledResult.applyRules,
        false,
        "applyRules false must not become null"
    );
    assert.equal(
        disabledResult.skipToIdpId,
        null,
        "missing idp should stay null"
    );

    const missingPolicyResult = applyInlinePolicyFields(resource, null);
    assert.equal(
        missingPolicyResult.sso,
        null,
        "missing policy should return nullable resource fields"
    );
});
