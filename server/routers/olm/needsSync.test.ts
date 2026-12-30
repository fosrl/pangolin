import { test } from "node:test";
import assert from "node:assert/strict";
import { olmNeedsSync } from "./needsSync";

const base = {
    firstPing: false,
    olmVersion: "1.11.2",
    reportedVersion: 1,
    currentVersion: 1
};

test("the first ping of a connection syncs even when the versions match", () => {
    assert.equal(olmNeedsSync({ ...base, firstPing: true }), true);
    assert.equal(
        olmNeedsSync({
            ...base,
            firstPing: true,
            reportedVersion: undefined,
            currentVersion: 0
        }),
        true
    );
});

test("later pings sync only when the versions differ", () => {
    assert.equal(olmNeedsSync(base), false);
    assert.equal(olmNeedsSync({ ...base, currentVersion: 3 }), true);
});

test("a missing version counts as 0", () => {
    const ping = { ...base, reportedVersion: undefined };
    assert.equal(olmNeedsSync({ ...ping, currentVersion: 0 }), false);
    assert.equal(olmNeedsSync({ ...ping, currentVersion: 2 }), true);
});

test("olms that never report a version are not synced on every ping", () => {
    const ping = { ...base, reportedVersion: undefined, currentVersion: 2 };
    assert.equal(olmNeedsSync({ ...ping, olmVersion: "1.3.0" }), false);
    assert.equal(olmNeedsSync({ ...ping, olmVersion: null }), false);
});

test("an unknown server version does not sync", () => {
    assert.equal(olmNeedsSync({ ...base, currentVersion: undefined }), false);
});
