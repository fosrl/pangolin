import { test } from "node:test";
import assert from "node:assert/strict";
import { isCountryInRegion } from "./regionMatch";

test("isCountryInRegion", () => {
    // Test undefined country code
    assert.equal(
        isCountryInRegion(undefined, "150"),
        false,
        "Undefined country code should return false"
    );

    // Test subregion matching (Western Europe)
    assert.equal(
        isCountryInRegion("DE", "155"),
        true,
        "Country should match its subregion"
    );
    assert.equal(
        isCountryInRegion("GB", "155"),
        false,
        "Country should NOT match wrong subregion"
    );

    // Test continent matching (Europe)
    assert.equal(
        isCountryInRegion("DE", "150"),
        true,
        "Country should match its continent"
    );
    assert.equal(
        isCountryInRegion("GB", "150"),
        true,
        "Different European country should match Europe"
    );
    assert.equal(
        isCountryInRegion("US", "150"),
        false,
        "Non-European country should NOT match Europe"
    );

    // Test case insensitivity
    assert.equal(
        isCountryInRegion("de", "155"),
        true,
        "Lowercase country code should work"
    );

    // Test invalid region code
    assert.equal(
        isCountryInRegion("DE", "999"),
        false,
        "Invalid region code should return false"
    );
});
