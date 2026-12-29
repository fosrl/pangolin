import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
    domainToCheckOnUpdate,
    isGrandfatheredForProvidedDomains
} from "./providedDomainRules";

const disabled = { domainId: "provided", subdomain: "app", enabled: false };

describe("domainToCheckOnUpdate", () => {
    test("checks the current domain when enabling", () => {
        assert.equal(
            domainToCheckOnUpdate({ enabled: true }, disabled),
            "provided"
        );
    });

    test("checks the new domain when enabling and moving at once", () => {
        assert.equal(
            domainToCheckOnUpdate(
                { enabled: true, domainId: "own", subdomain: "app" },
                disabled
            ),
            "own"
        );
    });

    test("checks a new domain or subdomain", () => {
        const current = { domainId: "own", subdomain: "app", enabled: true };
        assert.equal(
            domainToCheckOnUpdate({ domainId: "provided" }, current),
            "provided"
        );
        assert.equal(
            domainToCheckOnUpdate(
                { domainId: "own", subdomain: "other" },
                current
            ),
            "own"
        );
    });

    test("skips a save that changes neither the domain nor enabled", () => {
        assert.equal(domainToCheckOnUpdate({ ...disabled }, disabled), null);
        const enabled = { ...disabled, enabled: true };
        assert.equal(domainToCheckOnUpdate({ ...enabled }, enabled), null);
    });

    test("skips disabling", () => {
        assert.equal(
            domainToCheckOnUpdate(
                { enabled: false },
                { ...disabled, enabled: true }
            ),
            null
        );
    });

    test("skips resources without a domain", () => {
        assert.equal(
            domainToCheckOnUpdate(
                { enabled: true },
                { domainId: null, enabled: false }
            ),
            null
        );
    });
});

test("only users from before provided domains were paid are grandfathered", () => {
    assert.equal(
        isGrandfatheredForProvidedDomains("2026-01-01T00:00:00.000Z"),
        true
    );
    assert.equal(
        isGrandfatheredForProvidedDomains("2026-06-01T00:00:00.000Z"),
        false
    );
    assert.equal(isGrandfatheredForProvidedDomains(undefined), false);
});
