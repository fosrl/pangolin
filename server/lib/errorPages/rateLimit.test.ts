import { test } from "node:test";
import assert from "node:assert/strict";
import {
    MAX_PAGES_PER_IP,
    MAX_PAGES_TOTAL,
    takeErrorPageSlot
} from "./rateLimit";

test("takeErrorPageSlot limits one client without affecting others", () => {
    const now = 1_000_000;
    for (let i = 0; i < MAX_PAGES_PER_IP; i++) {
        assert.equal(takeErrorPageSlot("192.0.2.1", now), true);
    }
    assert.equal(takeErrorPageSlot("192.0.2.1", now), false);
    assert.equal(takeErrorPageSlot("192.0.2.2", now), true);
    assert.equal(takeErrorPageSlot("192.0.2.1", now + 60_000), true);
});

test("takeErrorPageSlot caps the total across clients", () => {
    const now = 2_000_000;
    for (let i = 0; i < MAX_PAGES_TOTAL; i++) {
        assert.equal(takeErrorPageSlot(`client-${i}`, now), true);
    }
    assert.equal(takeErrorPageSlot("another-client", now), false);
    assert.equal(takeErrorPageSlot("another-client", now + 60_000), true);
});
