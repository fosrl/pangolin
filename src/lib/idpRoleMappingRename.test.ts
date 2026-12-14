import {
    compileRoleMappingExpression,
    defaultRoleMappingConfig,
    detectRoleMappingConfig,
    renameRoleInRoleMapping
} from "./idpRoleMapping";
import { test } from "node:test";
import assert from "node:assert/strict";

function builderMapping(rules: { matchValue: string; roleNames: string[] }[]) {
    const config = defaultRoleMappingConfig();
    return compileRoleMappingExpression({
        ...config,
        mode: "mappingBuilder",
        mappingBuilder: {
            claimPath: "groupNames",
            rules: rules.map((rule, i) => ({ ...rule, id: `r${i}` }))
        }
    });
}

test("fixed roles rename", () => {
    assert.equal(
        renameRoleInRoleMapping("'Dev'", "Dev", "Engineer"),
        "'Engineer'",
        "A single fixed role must be renamed"
    );
    assert.equal(
        renameRoleInRoleMapping("['Member', 'Dev']", "Dev", "Engineer"),
        "['Member', 'Engineer']",
        "A fixed role in a list must be renamed, the others kept"
    );
    assert.equal(
        renameRoleInRoleMapping("['Member', 'Dev']", "Dev", "Member"),
        "'Member'",
        "Renaming onto a role already in the list must not duplicate it"
    );
    assert.equal(
        renameRoleInRoleMapping("'Member'", "Dev", "Engineer"),
        null,
        "A mapping without the role must be left alone"
    );
});

test("mapping builder rename", () => {
    const stored = builderMapping([
        { matchValue: "Engineering", roleNames: ["Dev", "Member"] },
        { matchValue: "Admins", roleNames: ["Admin"] }
    ]);
    const renamed = renameRoleInRoleMapping(stored, "Dev", "Engineer");

    assert.equal(
        renamed,
        builderMapping([
            { matchValue: "Engineering", roleNames: ["Engineer", "Member"] },
            { matchValue: "Admins", roleNames: ["Admin"] }
        ]),
        "The builder rules and the compiled expression must both be renamed"
    );
    assert.deepEqual(
        detectRoleMappingConfig(renamed).mappingBuilder.rules.map(
            (rule) => rule.roleNames
        ),
        [["Engineer", "Member"], ["Admin"]],
        "The builder must restore the renamed rules"
    );
    assert.equal(
        renameRoleInRoleMapping(stored, "Other", "Engineer"),
        null,
        "A builder mapping without the role must be left alone"
    );
});

test("raw expression rename", () => {
    assert.equal(
        renameRoleInRoleMapping(
            "contains(groups, 'x') && 'Dev' || 'Member'",
            "Dev",
            "Engineer"
        ),
        null,
        "Raw expressions must not be rewritten"
    );
    assert.equal(
        renameRoleInRoleMapping(null, "Dev", "Engineer"),
        null,
        "An empty mapping must be left alone"
    );
});
