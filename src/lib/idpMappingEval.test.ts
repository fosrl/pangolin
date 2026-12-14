import { evaluateMappings, normalizeRoleMappingResult } from "./idpMappingEval";
import { compileRoleMappingExpression } from "./idpRoleMapping";
import { test } from "node:test";
import assert from "node:assert/strict";

const claims = {
    email: "jane@example.com",
    groups: ["admins", "eng"],
    org: "acme"
};

test("org mapping", () => {
    const run = (orgMapping: string | null, orgId = "acme") =>
        evaluateMappings({ claims, orgId, orgMapping, roleMapping: null })
            .orgMapping;

    assert.equal(run(null), null, "No org mapping must evaluate to null");
    assert.equal(
        run("contains(groups, 'eng')")?.passed,
        true,
        "An org mapping returning true must pass"
    );
    assert.equal(
        run("org")?.passed,
        true,
        "An org mapping returning the orgId must pass"
    );
    assert.equal(
        run("'{{orgId}}'")?.expression,
        "'acme'",
        "{{orgId}} must be replaced"
    );
    assert.equal(
        run("org", "other")?.passed,
        false,
        "An org mapping returning another org must fail"
    );
    const invalid = run("groups[");
    assert.equal(invalid?.passed, false, "An invalid org mapping must fail");
    assert.equal(
        typeof invalid?.error,
        "string",
        "An invalid org mapping must return its error instead of throwing"
    );
});

test("role mapping", () => {
    const run = (roleMapping: string) =>
        evaluateMappings({
            claims,
            orgId: "acme",
            orgMapping: null,
            roleMapping
        }).roleMapping;

    assert.deepEqual(run("'Member'")?.roleNames, ["Member"], "String result");
    assert.deepEqual(
        run("groups")?.roleNames,
        ["admins", "eng"],
        "Array result"
    );
    assert.deepEqual(run("email == 'x'")?.roleNames, [], "Non-string result");
    assert.deepEqual(
        run("groups")?.result,
        ["admins", "eng"],
        "The raw result must be kept"
    );
    assert.equal(
        typeof run("groups[")?.error,
        "string",
        "An invalid role mapping must return its error instead of throwing"
    );

    const builder = compileRoleMappingExpression({
        mode: "mappingBuilder",
        fixedRoleNames: [],
        mappingBuilder: {
            claimPath: "groups",
            rules: [{ matchValue: "admins", roleNames: ["Admin"] }]
        },
        rawExpression: ""
    });
    assert.deepEqual(
        run(builder)?.roleNames,
        ["Admin"],
        "A mapping builder value must be unwrapped before evaluation"
    );
});

test("normalizeRoleMappingResult", () => {
    assert.deepEqual(
        normalizeRoleMappingResult([" a ", "a", 1, "", "b"]),
        ["a", "b"],
        "Arrays must be trimmed, de-duplicated and keep only strings"
    );
});
