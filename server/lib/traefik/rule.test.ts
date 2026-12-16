import { test } from "node:test";
import assert from "node:assert/strict";
import {
    appendPathMatch,
    buildHostRule,
    computeRedirectPriority,
    computeRoutePriority,
    domainsFromHostRule,
    matchesPath,
    pickResourceForHost,
    ruleValue
} from "./rule";

test("matchesPath", () => {
    // No path config matches everything
    assert.equal(matchesPath("/anything", null, null), true, "null path");
    assert.equal(matchesPath("/anything", "/a", null), true, "null type");
    assert.equal(
        matchesPath("/anything", null, "prefix"),
        true,
        "null path w/ type"
    );

    // exact
    assert.equal(matchesPath("/api", "/api", "exact"), true, "exact match");
    assert.equal(
        matchesPath("/api/", "/api", "exact"),
        false,
        "exact trailing slash"
    );
    assert.equal(matchesPath("/api/x", "/api", "exact"), false, "exact child");
    assert.equal(
        matchesPath("/api", "api", "exact"),
        true,
        "exact leading slash added"
    );

    // prefix (segment-aware, like Traefik v3 PathPrefix)
    assert.equal(
        matchesPath("/products", "/products", "prefix"),
        true,
        "prefix itself"
    );
    assert.equal(
        matchesPath("/products/", "/products", "prefix"),
        true,
        "prefix slash"
    );
    assert.equal(
        matchesPath("/products/shoes", "/products", "prefix"),
        true,
        "prefix child"
    );
    assert.equal(
        matchesPath("/productsforsale", "/products", "prefix"),
        false,
        "prefix partial segment"
    );
    assert.equal(
        matchesPath("/products/shoes", "/products/", "prefix"),
        true,
        "prefix with trailing slash"
    );
    assert.equal(
        matchesPath("/products", "/products/", "prefix"),
        false,
        "trailing-slash prefix vs bare"
    );
    assert.equal(
        matchesPath("/other", "/products", "prefix"),
        false,
        "prefix miss"
    );

    // regex (unanchored, like PathRegexp)
    assert.equal(
        matchesPath("/api/v1/x", "^/api/.*", "regex"),
        true,
        "regex anchored"
    );
    assert.equal(
        matchesPath("/x/api/v1", "/api/", "regex"),
        true,
        "regex unanchored"
    );
    assert.equal(matchesPath("/foo", "^/api", "regex"), false, "regex miss");
    assert.equal(
        matchesPath("/foo", "(", "regex"),
        false,
        "invalid regex never matches"
    );
});

test("priority", () => {
    // Resource routers: explicit override, else derived from path specificity
    assert.equal(computeRoutePriority(null, null, null), 100, "default");
    assert.equal(computeRoutePriority(100, null, null), 100, "100 is auto");
    assert.equal(computeRoutePriority(500, "/a", "exact"), 500, "explicit");
    assert.equal(computeRoutePriority(null, "/a", "exact"), 115, "exact");
    assert.equal(computeRoutePriority(null, "/a", "prefix"), 113, "prefix");
    assert.equal(computeRoutePriority(null, "/a", "regex"), 112, "regex");
    assert.equal(computeRoutePriority(null, "/", "prefix"), 1, "catch-all");

    // Redirect routers always land above any resource router (max 1000)
    assert.equal(
        computeRedirectPriority(null, null, null),
        1100,
        "redirect default"
    );
    assert.equal(
        computeRedirectPriority(null, "/", "prefix"),
        1001,
        "redirect catch-all"
    );
    assert.equal(
        computeRedirectPriority(1, null, null),
        1001,
        "redirect lowest explicit"
    );
    assert.equal(
        computeRedirectPriority(1000, null, null),
        2000,
        "redirect highest explicit"
    );
    assert.equal(
        computeRedirectPriority(1, "/", "prefix") >
            computeRoutePriority(1000, "/a", "exact"),
        true,
        "weakest redirect beats strongest resource"
    );
});

test("rule quoting", () => {
    // Ordinary values keep the backtick form
    assert.equal(ruleValue("/api"), "`/api`", "plain value");
    assert.equal(
        buildHostRule("app.example.com"),
        "Host(`app.example.com`)",
        "plain host"
    );
    assert.equal(
        buildHostRule("*.example.com", true),
        "HostRegexp(`^[^.]+\\.example\\.com$`)",
        "wildcard host"
    );
    assert.equal(
        buildHostRule("*.example.com", true, false),
        "HostRegexp(`^[^.]+\\.example\\.com$`)",
        "wildcard host without its base"
    );
    assert.equal(
        buildHostRule("*.apps.example.com", true, true),
        "HostRegexp(`^([^.]+\\.)?apps\\.example\\.com$`)",
        "wildcard host with its base"
    );
    assert.equal(
        buildHostRule("app.example.com", false, true),
        "Host(`app.example.com`)",
        "matchBaseDomain is ignored without a wildcard"
    );

    const withBase = new RegExp("^([^.]+\\.)?apps\\.example\\.com$");
    assert.equal(withBase.test("apps.example.com"), true, "matches the base");
    assert.equal(withBase.test("a.apps.example.com"), true, "matches a label");
    assert.equal(
        withBase.test("a.b.apps.example.com"),
        false,
        "one label only"
    );
    assert.equal(withBase.test("xapps.example.com"), false, "no suffix match");

    // The path clause has to bind to both hosts, which an || would not
    assert.equal(
        appendPathMatch(
            buildHostRule("*.example.com", true, true),
            "/x",
            "exact"
        ),
        "HostRegexp(`^([^.]+\\.)?example\\.com$`) && Path(`/x`)",
        "path applies to the wildcard and its base"
    );

    // The cert domain is recovered from every rule buildHostRule emits
    const certDomains = (
        fullDomain: string,
        wildcard?: boolean,
        matchBaseDomain?: boolean
    ) =>
        domainsFromHostRule(
            appendPathMatch(
                buildHostRule(fullDomain, wildcard, matchBaseDomain),
                "/x",
                "prefix"
            )
        ).join(",");
    assert.equal(
        certDomains("app.example.com"),
        "app.example.com",
        "cert domain for a plain host"
    );
    assert.equal(
        certDomains("*.example.com", true),
        "*.example.com",
        "cert domain for a wildcard"
    );
    assert.equal(
        certDomains("*.test.example.com", true, true),
        "*.test.example.com",
        "cert domain for a wildcard with its base"
    );
    assert.equal(
        domainsFromHostRule("HostRegexp(`^api-.+\\.example\\.com$`)").join(","),
        "",
        "foreign HostRegexp yields nothing"
    );

    const pick = (host: string, rows: string[]) =>
        pickResourceForHost(rows, host, (r) => r);
    assert.equal(
        pick("a.example.com", ["*.example.com", "a.example.com"]),
        "a.example.com",
        "exact beats wildcard"
    );
    assert.equal(
        pick("apps.example.com", ["*.example.com", "*.apps.example.com"]),
        "*.apps.example.com",
        "base of the narrower wildcard beats the broader wildcard"
    );
    assert.equal(
        pick("a.b.example.com", ["*.example.com", "*.b.example.com"]),
        "*.b.example.com",
        "most specific wildcard wins"
    );
    assert.equal(pick("a.example.com", []), undefined, "no match");

    assert.equal(
        appendPathMatch("Host(`a.com`)", "/x", "exact"),
        "Host(`a.com`) && Path(`/x`)",
        "plain exact path"
    );
    assert.equal(
        appendPathMatch("Host(`a.com`)", "^/v[0-9]+/", "regex"),
        "Host(`a.com`) && PathRegexp(`^/v[0-9]+/`)",
        "plain regex path"
    );
    // PathPrefix is a string prefix in Traefik, so it must be paired with an
    // exact Path to stay segment-aware like matchesPath.
    assertEquals(
        appendPathMatch("Host(`a.com`)", "/products", "prefix"),
        "Host(`a.com`) && (Path(`/products`) || PathPrefix(`/products/`))",
        "plain prefix path stays segment-aware"
    );
    assertEquals(
        appendPathMatch("Host(`a.com`)", "products", "prefix"),
        "Host(`a.com`) && (Path(`/products`) || PathPrefix(`/products/`))",
        "prefix path gets a leading slash"
    );
    assertEquals(
        appendPathMatch("Host(`a.com`)", "/products/", "prefix"),
        "Host(`a.com`) && PathPrefix(`/products/`)",
        "prefix ending in a slash needs no exact clause"
    );

    // A backtick must not be able to close the literal and inject matchers
    const injectedPath = "/a`) || Host(`victim.example.com`) && PathPrefix(`/";
    assert.equal(
        appendPathMatch("Host(`attacker.example.com`)", injectedPath, "exact"),
        'Host(`attacker.example.com`) && Path("/a`) || Host(`victim.example.com`) && PathPrefix(`/")',
        "injected exact path stays one literal"
    );
    assert.equal(
        appendPathMatch("Host(`a.com`)", "`) || HostRegexp(`.+", "regex"),
        'Host(`a.com`) && PathRegexp("`) || HostRegexp(`.+")',
        "injected regex path stays one literal"
    );
    assert.equal(
        buildHostRule("x`) || Host(`victim.example.com"),
        'Host("x`) || Host(`victim.example.com")',
        "injected host stays one literal"
    );

    // Double-quoted form escapes quotes, backslashes and control characters
    assert.equal(
        ruleValue('`"\\\n'),
        '"`\\"\\\\\\n"',
        "escapes in quoted form"
    );
});
