import { test } from "node:test";
import assert from "node:assert/strict";
import {
    invalidateLocalVerifySessionCache,
    invalidateVerifySessionCache,
    matchesScope,
    verifySessionCache
} from "./verifySessionCache";
import { testId } from "@test/db";

const id = testId("verifycache");

test("an org change matches the org's entries and host-wide ones", () => {
    assert.equal(matchesScope({ orgId: "a" }, { orgId: "a" }), true);
    assert.equal(matchesScope({ orgId: "b" }, { orgId: "a" }), false);
    assert.equal(matchesScope({ anyOrg: true }, { orgId: "a" }), true);
    assert.equal(matchesScope({ anyOrg: true }, { resourceId: 1 }), true);
    assert.equal(matchesScope({}, { orgId: "a" }), false);
});

test("session and user changes match only their own entries", () => {
    const tags = {
        orgId: "a",
        resourceId: 1,
        sessionId: "s",
        userSessionId: "u",
        userId: "x"
    };
    assert.equal(matchesScope(tags, { sessionId: "s" }), true);
    assert.equal(matchesScope(tags, { sessionId: "t" }), false);
    assert.equal(matchesScope(tags, { userSessionId: "u" }), true);
    assert.equal(matchesScope(tags, { userId: "x" }), true);
    assert.equal(matchesScope(tags, { userId: "y" }), false);
    // host-wide entries aren't dropped by session changes
    assert.equal(matchesScope({ anyOrg: true }, { userId: "x" }), false);
    assert.equal(matchesScope({}, { all: true }), true);
});

test("keeps null values apart from misses", () => {
    verifySessionCache.set(`${id}:null`, null, { orgId: id });
    assert.equal(verifySessionCache.get(`${id}:null`), null);
    assert.equal(verifySessionCache.get(`${id}:missing`), undefined);
});

test("drops only the matching entries", () => {
    const org = `${id}-org`;
    verifySessionCache.set(
        `${id}:resource`,
        { r: 1 },
        {
            orgId: org,
            resourceId: 1
        }
    );
    verifySessionCache.set(
        `${id}:session`,
        { s: 1 },
        {
            orgId: org,
            resourceId: 1,
            sessionId: `${id}-s`
        }
    );
    verifySessionCache.set(`${id}:other`, { o: 1 }, { orgId: `${id}-b` });

    assert.equal(
        invalidateLocalVerifySessionCache({ sessionId: `${id}-s` }),
        1
    );
    assert.equal(verifySessionCache.get(`${id}:session`), undefined);
    assert.deepEqual(verifySessionCache.get(`${id}:resource`), { r: 1 });

    invalidateLocalVerifySessionCache({ orgId: org });
    assert.equal(verifySessionCache.get(`${id}:resource`), undefined);
    assert.deepEqual(verifySessionCache.get(`${id}:other`), { o: 1 });
});

test("invalidateVerifySessionCache drops this process's entries", async () => {
    verifySessionCache.set(`${id}:user`, { u: 1 }, { userId: `${id}-u` });
    await invalidateVerifySessionCache({ userId: `${id}-u` });
    assert.equal(verifySessionCache.get(`${id}:user`), undefined);
});
