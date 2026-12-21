import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { SUGGESTIONS, suggestionSection } from "./aiAssistantSuggestions";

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
