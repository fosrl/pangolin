/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseScope } from "./verifySessionCacheTransport";

test("parses each scope", () => {
    assert.deepEqual(parseScope('{"orgId":"a"}'), { orgId: "a" });
    assert.deepEqual(parseScope('{"resourceId":3}'), { resourceId: 3 });
    assert.deepEqual(parseScope('{"sessionId":"s"}'), { sessionId: "s" });
    assert.deepEqual(parseScope('{"userSessionId":"u"}'), {
        userSessionId: "u"
    });
    assert.deepEqual(parseScope('{"userId":"x"}'), { userId: "x" });
    assert.deepEqual(parseScope('{"all":true}'), { all: true });
});

test("rejects anything else", () => {
    assert.equal(parseScope("not json"), null);
    assert.equal(parseScope("null"), null);
    assert.equal(parseScope('{"resourceId":"3"}'), null);
    assert.equal(parseScope('{"all":"yes"}'), null);
});
