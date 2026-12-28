import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
    DASHBOARD_PAGES,
    canOpenDashboardPath,
    dashboardPathOf,
    inDashboardPath,
    isDashboardPath,
    isReadToolName
} from "./aiAssistantNavigation";

const appDir = path.join(process.cwd(), "src", "app");

/** whether a Next page exists for these URL segments, route groups included */
function pageExists(dir: string, segments: string[]): boolean {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const groups = entries.filter(
        (e) => e.isDirectory() && /^\(.+\)$/.test(e.name)
    );
    if (segments.length === 0) {
        if (entries.some((e) => e.isFile() && e.name === "page.tsx")) {
            return true;
        }
        return groups.some((g) => pageExists(path.join(dir, g.name), []));
    }
    const [first, ...rest] = segments;
    const name = first === "{orgId}" ? "[orgId]" : first;
    if (entries.some((e) => e.isDirectory() && e.name === name)) {
        if (pageExists(path.join(dir, name), rest)) return true;
    }
    return groups.some((g) => pageExists(path.join(dir, g.name), segments));
}

describe("assistant navigation", () => {
    test("every page in the prompt exists", () => {
        for (const page of DASHBOARD_PAGES) {
            assert.ok(
                pageExists(appDir, page.path.split("/").filter(Boolean)),
                `${page.path} has no page in src/app`
            );
        }
    });

    test("only paths on this dashboard", () => {
        assert.equal(isDashboardPath("/acme/settings/sites"), true);
        assert.equal(
            isDashboardPath("/acme/settings/logs/request?page=2"),
            true
        );
        for (const bad of [
            "https://evil.example",
            "//evil.example/x",
            "javascript:alert(1)",
            "/acme/../admin",
            "/acme/%2e%2e/admin",
            "/acme/settings/%2E%2E/%2e%2e/admin",
            "acme/settings",
            "/acme/settings#x",
            "/acme\\settings"
        ]) {
            assert.equal(isDashboardPath(bad), false, bad);
        }
    });

    test("only orgs the user administers, and admin pages for server admins", () => {
        const admin = { adminOrgIds: ["acme"], serverAdmin: false };
        assert.equal(canOpenDashboardPath("/acme/settings/sites", admin), true);
        assert.equal(
            canOpenDashboardPath("/other/settings/sites", admin),
            false
        );
        assert.equal(canOpenDashboardPath("/admin/users", admin), false);
        assert.equal(
            canOpenDashboardPath("/admin/users", {
                adminOrgIds: [],
                serverAdmin: true
            }),
            true
        );
    });

    test("a change's Open button goes to the page its result links to", () => {
        const result = (data: unknown) => ({
            content: [{ type: "text", text: JSON.stringify(data) }]
        });
        assert.equal(
            dashboardPathOf(
                result({
                    site: { siteId: 1 },
                    dashboard:
                        "https://pangolin.example.com/acme/settings/sites/s1"
                })
            ),
            "/acme/settings/sites/s1"
        );
        assert.equal(
            dashboardPathOf(
                result({
                    privateResource: {
                        dashboard: "https://pangolin.example.com/acme/x"
                    }
                })
            ),
            "/acme/x"
        );
        assert.equal(dashboardPathOf(result({ ok: true })), null);
        assert.equal(
            dashboardPathOf({ content: [{ type: "text", text: "nope" }] }),
            null
        );
        assert.equal(dashboardPathOf(undefined), null);

        assert.equal(isReadToolName("get_site"), true);
        assert.equal(isReadToolName("create_site"), false);
    });

    test("links to this dashboard open in place, others don't", () => {
        const origin = "https://pangolin.example.com";
        assert.equal(
            inDashboardPath(
                "https://pangolin.example.com/acme/settings/sites",
                origin
            ),
            "/acme/settings/sites"
        );
        assert.equal(
            inDashboardPath("/acme/settings/sites", origin),
            "/acme/settings/sites"
        );
        // the configured dashboard URL counts too
        assert.equal(
            inDashboardPath(
                "https://pangolin.example.com/acme/settings/sites",
                ["http://localhost:3002", "https://pangolin.example.com/"]
            ),
            "/acme/settings/sites"
        );
        assert.equal(
            inDashboardPath("https://dashboard.pangolin.net/acme", [
                "http://localhost:3002",
                "https://pangolin.example.com"
            ]),
            null
        );
        for (const other of [
            "https://docs.pangolin.net/manage/sites",
            "//evil.example/x",
            "javascript:alert(1)",
            "mailto:support@example.com",
            "https://pangolin.example.com.evil.example/acme"
        ]) {
            assert.equal(inDashboardPath(other, origin), null, other);
        }
    });
});
