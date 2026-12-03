import { evaluateRoleMapping } from "./evaluateRoleMapping";
import { compileRoleMappingExpression } from "@app/lib/idpRoleMapping";
import { test } from "node:test";
import assert from "node:assert/strict";

const claims = {
    email: "jane@example.com",
    groups: ["group-id-1", "group-id-2"],
    groupNames: ["Admins", "Engineering"]
};

test("fixed roles", () => {
    assert.deepEqual(
        evaluateRoleMapping("'Member'", claims),
        ["Member"],
        "A single quoted role must resolve to that role"
    );
    assert.deepEqual(
        evaluateRoleMapping("['Member', 'Admin']", claims),
        ["Member", "Admin"],
        "A quoted role array must resolve to every role"
    );
});

test("mapping builder", () => {
    const stored = compileRoleMappingExpression({
        mode: "mappingBuilder",
        fixedRoleNames: [],
        mappingBuilder: {
            claimPath: "groupNames",
            rules: [
                { matchValue: "Admins", roleNames: ["Admin"] },
                { matchValue: "Engineering", roleNames: ["Member", "Admin"] },
                { matchValue: "Sales", roleNames: ["Sales"] }
            ]
        },
        rawExpression: ""
    });

    assert.deepEqual(
        evaluateRoleMapping(stored, claims),
        ["Admin", "Member"],
        "Builder rules must match on the claim path and dedupe roles"
    );
});

test("raw expression", () => {
    assert.deepEqual(
        evaluateRoleMapping("groupNames", claims),
        ["Admins", "Engineering"],
        "A raw expression must return the claim values"
    );
    assert.deepEqual(
        evaluateRoleMapping(
            "contains(groups, 'group-id-1') && 'Admin'",
            claims
        ),
        ["Admin"],
        "A raw expression can return a single role"
    );
    assert.deepEqual(
        evaluateRoleMapping("missing", claims),
        [],
        "A missing claim must resolve to no roles"
    );
});

test("empty mapping", () => {
    assert.deepEqual(
        evaluateRoleMapping(null, claims),
        [],
        "A null mapping must resolve to no roles"
    );
    assert.deepEqual(
        evaluateRoleMapping("  ", claims),
        [],
        "A blank mapping must resolve to no roles"
    );
});
