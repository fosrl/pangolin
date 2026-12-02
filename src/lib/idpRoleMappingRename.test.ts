import {
    compileRoleMappingExpression,
    defaultRoleMappingConfig,
    detectRoleMappingConfig,
    renameRoleInRoleMapping
} from "./idpRoleMapping";
import { assertEquals, assertEqualsObj } from "@test/assert";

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

function testFixedRoles() {
    console.log("Running fixed roles rename tests...");

    assertEquals(
        renameRoleInRoleMapping("'Dev'", "Dev", "Engineer"),
        "'Engineer'",
        "A single fixed role must be renamed"
    );
    assertEquals(
        renameRoleInRoleMapping("['Member', 'Dev']", "Dev", "Engineer"),
        "['Member', 'Engineer']",
        "A fixed role in a list must be renamed, the others kept"
    );
    assertEquals(
        renameRoleInRoleMapping("['Member', 'Dev']", "Dev", "Member"),
        "'Member'",
        "Renaming onto a role already in the list must not duplicate it"
    );
    assertEquals(
        renameRoleInRoleMapping("'Member'", "Dev", "Engineer"),
        null,
        "A mapping without the role must be left alone"
    );
}

function testMappingBuilder() {
    console.log("Running mapping builder rename tests...");

    const stored = builderMapping([
        { matchValue: "Engineering", roleNames: ["Dev", "Member"] },
        { matchValue: "Admins", roleNames: ["Admin"] }
    ]);
    const renamed = renameRoleInRoleMapping(stored, "Dev", "Engineer");

    assertEquals(
        renamed,
        builderMapping([
            { matchValue: "Engineering", roleNames: ["Engineer", "Member"] },
            { matchValue: "Admins", roleNames: ["Admin"] }
        ]),
        "The builder rules and the compiled expression must both be renamed"
    );
    assertEqualsObj(
        detectRoleMappingConfig(renamed).mappingBuilder.rules.map(
            (rule) => rule.roleNames
        ),
        [["Engineer", "Member"], ["Admin"]],
        "The builder must restore the renamed rules"
    );
    assertEquals(
        renameRoleInRoleMapping(stored, "Other", "Engineer"),
        null,
        "A builder mapping without the role must be left alone"
    );
}

function testRawExpression() {
    console.log("Running raw expression rename tests...");

    assertEquals(
        renameRoleInRoleMapping(
            "contains(groups, 'x') && 'Dev' || 'Member'",
            "Dev",
            "Engineer"
        ),
        null,
        "Raw expressions must not be rewritten"
    );
    assertEquals(
        renameRoleInRoleMapping(null, "Dev", "Engineer"),
        null,
        "An empty mapping must be left alone"
    );
}

testFixedRoles();
testMappingBuilder();
testRawExpression();
console.log("All role mapping rename tests passed");
