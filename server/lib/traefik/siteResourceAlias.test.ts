import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSiteResourceAliasCertPlaceholders } from "./siteResourceAlias";

function build(tls: any | null, existingFullDomains = new Set<string>()) {
    const config_output: any = { http: {} };
    buildSiteResourceAliasCertPlaceholders({
        config_output,
        siteResourcesWithFullDomain: [
            { siteResourceId: 7, fullDomain: "app.example.com" }
        ],
        existingFullDomains,
        maintenancePageUiUrl: "http://localhost:3002",
        redirectHttpsMiddlewareName: "redirect-https",
        resolveTls: () => tls
    });
    return config_output;
}

test("skips the alias entirely when there is no cert yet", () => {
    const config_output = build(null);
    // Not even the HTTP redirect router: it would send visitors to an
    // HTTPS router that does not exist.
    assert.deepEqual(config_output.http, {});
});

test("adds the placeholder routers when there is a cert", () => {
    const config_output = build({});
    assert.deepEqual(Object.keys(config_output.http.routers).sort(), [
        "site-resource-cert-7-router",
        "site-resource-cert-7-router-assets",
        "site-resource-cert-7-router-redirect"
    ]);
    const router = config_output.http.routers["site-resource-cert-7-router"];
    assert.match(router.rule, /app\.example\.com/);
    assert.equal(router.priority, 100);
    assert.ok(config_output.http.services["site-resource-cert-7-service"]);
    assert.ok(config_output.http.middlewares["site-resource-cert-7-rewrite"]);
});

test("skips domains a public resource already covers", () => {
    const config_output = build({}, new Set(["app.example.com"]));
    assert.deepEqual(config_output.http, {});
});
