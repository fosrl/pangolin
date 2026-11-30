import { test } from "node:test";
import assert from "node:assert/strict";
import { getSiteResourceParamsSchema } from "./getSiteResource";

test("site resource id only params", () => {
    const result = getSiteResourceParamsSchema.safeParse({
        siteResourceId: "42"
    });

    assert.equal(
        result.success,
        true,
        "siteResourceId-only integration routes should pass validation"
    );

    if (result.success) {
        assert.equal(
            result.data.siteResourceId,
            42,
            "siteResourceId should be parsed as a number"
        );
        assert.equal(
            result.data.orgId,
            undefined,
            "orgId should remain optional"
        );
    }
});

test("org scoped params remain supported", () => {
    const result = getSiteResourceParamsSchema.safeParse({
        siteResourceId: "42",
        orgId: "org-id"
    });

    assert.equal(
        result.success,
        true,
        "org-scoped routes should continue to pass validation"
    );
});

test("invalid site resource id", () => {
    const result = getSiteResourceParamsSchema.safeParse({
        siteResourceId: "not-a-number"
    });

    assert.equal(
        result.success,
        false,
        "non-numeric siteResourceIds should fail validation"
    );
});
