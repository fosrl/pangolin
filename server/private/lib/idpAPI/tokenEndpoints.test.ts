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
import { assertEntraTokenUrl } from "./tokenEndpoints";

test("assertEntraTokenUrl accepts Microsoft's login host", () => {
    const url =
        "https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/oauth2/v2.0/token";
    assert.equal(assertEntraTokenUrl(url), url);
});

test("assertEntraTokenUrl rejects every other destination", () => {
    for (const url of [
        "",
        "not a url",
        "http://login.microsoftonline.com/t/oauth2/v2.0/token",
        "https://login.microsoftonline.com:8443/t/oauth2/v2.0/token",
        "https://login.microsoftonline.com.example.com/t/oauth2/v2.0/token",
        "https://login.microsoftonline.com@example.com/t/oauth2/v2.0/token",
        "http://169.254.169.254/latest/meta-data/",
        "http://127.0.0.1:3001/api/v1/",
        "http://[::1]/"
    ]) {
        assert.throws(() => assertEntraTokenUrl(url), /Token URL/, url);
    }
});
