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

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import config from "@server/lib/config";
import {
    fetchRemoteListText,
    parseRemoteListText,
    RemoteListError
} from "./remoteLists";

describe("parseRemoteListText", () => {
    test("applies the configured domain limit", (t) => {
        const settings = config.getRawConfig().dns_blocklists;
        const original = settings.max_list_domains;
        t.after(() => {
            settings.max_list_domains = original;
        });
        settings.max_list_domains = 2;
        assert.equal(
            parseRemoteListText("a.example.com\nb.example.com\n", "block")
                .count,
            2
        );
        assert.throws(
            () =>
                parseRemoteListText(
                    "a.example.com\nb.example.com\nc.example.com\n",
                    "block"
                ),
            /at most 2 are allowed/
        );
    });

    test("block lists apply their own exceptions", () => {
        const parsed = parseRemoteListText(
            "! AdGuard\n||ads.example.com^\n||ok.ads.example.com^\n@@||ok.ads.example.com^\n/regex/\n",
            "block"
        );
        assert.equal(parsed.domains, "ads.example.com");
        assert.equal(parsed.count, 1);
        assert.equal(parsed.skippedLines, 1);
    });

    test("allow lists keep exceptions as entries", () => {
        const parsed = parseRemoteListText(
            "@@||a.example.com^\nb.example.com\n",
            "allow"
        );
        assert.equal(parsed.domains, "a.example.com\nb.example.com");
    });

    test("a page with no domains is an error", () => {
        assert.throws(
            () =>
                parseRemoteListText(
                    "<html><body>Not found</body></html>",
                    "block"
                ),
            RemoteListError
        );
    });
});

describe("fetchRemoteListText", () => {
    test("refuses non-http schemes", async () => {
        await assert.rejects(
            fetchRemoteListText("file:///etc/hosts", null),
            RemoteListError
        );
    });

    test("refuses loopback and localhost", async () => {
        await assert.rejects(
            fetchRemoteListText("http://127.0.0.1/list.txt", null)
        );
        await assert.rejects(
            fetchRemoteListText("http://localhost/list.txt", null)
        );
        await assert.rejects(
            fetchRemoteListText("http://169.254.169.254/latest/meta-data", null)
        );
    });
});
