import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
    CHANGE_SUGGESTIONS,
    SUGGESTIONS,
    suggestionSection,
    suggestionsFor
} from "./aiAssistantSuggestions";

describe("assistant suggestions", () => {
    test("each page gets suggestions for its section", () => {
        const cases: [string, string][] = [
            ["/acme/settings/sites", "sites"],
            ["/acme/settings/sites/s1/general", "sites"],
            ["/acme/settings/resources/public", "publicResources"],
            ["/acme/settings/resources/private/r1", "privateResources"],
            ["/acme/settings/clients/machine", "clients"],
            ["/acme/settings/access/users", "access"],
            ["/acme/settings/logs/request?page=2", "logs"],
            ["/acme/settings/domains", "domains"],
            ["/acme/settings/alerting", "monitoring"],
            ["/admin/users", "admin"],
            ["/acme/settings/general", "general"],
            ["/acme", "general"],
            ["/", "general"]
        ];
        for (const [p, section] of cases) {
            assert.equal(suggestionSection(p), section, p);
        }
    });

    test("a read-only assistant only suggests looking things up", () => {
        const all = new Set(Object.values(SUGGESTIONS).flat());
        for (const key of CHANGE_SUGGESTIONS) {
            assert.ok(all.has(key), `${key} is not a suggestion`);
        }
        const pages = [
            "/acme",
            "/acme/settings/sites",
            "/acme/settings/resources/public",
            "/acme/settings/resources/private",
            "/acme/settings/clients",
            "/acme/settings/access/users",
            "/acme/settings/logs/request",
            "/acme/settings/domains",
            "/acme/settings/alerting",
            "/admin/users"
        ];
        for (const page of pages) {
            const readOnly = suggestionsFor(page, { readOnly: true });
            assert.ok(readOnly.length > 0, `nothing left on ${page}`);
            assert.ok(
                readOnly.every((k) => !CHANGE_SUGGESTIONS.has(k)),
                page
            );
            assert.deepEqual(
                suggestionsFor(page),
                SUGGESTIONS[suggestionSection(page)]
            );
        }
    });

    test("every suggestion has its text in en-US.json", () => {
        const messages = JSON.parse(
            fs.readFileSync(
                path.join(process.cwd(), "messages", "en-US.json"),
                "utf8"
            )
        ) as Record<string, unknown>;
        for (const keys of Object.values(SUGGESTIONS)) {
            assert.ok(keys.length >= 3);
            for (const key of keys) {
                assert.equal(typeof messages[key], "string", key);
            }
        }
    });
});
