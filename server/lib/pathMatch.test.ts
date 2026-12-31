import { test } from "node:test";
import assert from "node:assert/strict";
import { isPathAllowed } from "@server/lib/pathMatch";

test("path matching", () => {
    // Test exact matching
    assert.equal(
        isPathAllowed("foo", "foo"),
        true,
        "Exact match should be allowed"
    );
    assert.equal(
        isPathAllowed("foo", "bar"),
        false,
        "Different segments should not match"
    );
    assert.equal(
        isPathAllowed("foo/bar", "foo/bar"),
        true,
        "Exact multi-segment match should be allowed"
    );
    assert.equal(
        isPathAllowed("foo/bar", "foo/baz"),
        false,
        "Partial multi-segment match should not be allowed"
    );

    // Test with leading and trailing slashes
    assert.equal(
        isPathAllowed("/foo", "foo"),
        true,
        "Pattern with leading slash should match"
    );
    assert.equal(
        isPathAllowed("foo/", "foo"),
        true,
        "Pattern with trailing slash should match"
    );
    assert.equal(
        isPathAllowed("/foo/", "foo"),
        true,
        "Pattern with both leading and trailing slashes should match"
    );
    assert.equal(
        isPathAllowed("foo", "/foo/"),
        true,
        "Path with leading and trailing slashes should match"
    );

    // Test simple wildcard matching
    assert.equal(
        isPathAllowed("*", "foo"),
        true,
        "Single wildcard should match any single segment"
    );
    assert.equal(
        isPathAllowed("*", "foo/bar"),
        true,
        "Single wildcard should match multiple segments"
    );
    assert.equal(
        isPathAllowed("*/bar", "foo/bar"),
        true,
        "Wildcard prefix should match"
    );
    assert.equal(
        isPathAllowed("foo/*", "foo/bar"),
        true,
        "Wildcard suffix should match"
    );
    assert.equal(
        isPathAllowed("foo/*/baz", "foo/bar/baz"),
        true,
        "Wildcard in middle should match"
    );

    // Test multiple wildcards
    assert.equal(
        isPathAllowed("*/*", "foo/bar"),
        true,
        "Multiple wildcards should match corresponding segments"
    );
    assert.equal(
        isPathAllowed("*/*/*", "foo/bar/baz"),
        true,
        "Three wildcards should match three segments"
    );
    assert.equal(
        isPathAllowed("foo/*/*", "foo/bar/baz"),
        true,
        "Specific prefix with wildcards should match"
    );
    assert.equal(
        isPathAllowed("*/*/baz", "foo/bar/baz"),
        true,
        "Wildcards with specific suffix should match"
    );

    // Test wildcard consumption behavior
    assert.equal(
        isPathAllowed("*", ""),
        true,
        "Wildcard should optionally consume segments"
    );
    assert.equal(
        isPathAllowed("foo/*", "foo"),
        true,
        "Trailing wildcard should be optional"
    );
    assert.equal(
        isPathAllowed("*/*", "foo"),
        true,
        "Multiple wildcards can match fewer segments"
    );
    assert.equal(
        isPathAllowed("*/*/*", "foo/bar"),
        true,
        "Extra wildcards can be skipped"
    );

    // Test complex nested paths
    assert.equal(
        isPathAllowed("api/*/users", "api/v1/users"),
        true,
        "API versioning pattern should match"
    );
    assert.equal(
        isPathAllowed("api/*/users/*", "api/v1/users/123"),
        true,
        "API resource pattern should match"
    );
    assert.equal(
        isPathAllowed("api/*/users/*/profile", "api/v1/users/123/profile"),
        true,
        "Nested API pattern should match"
    );

    // Test for the requested padbootstrap* pattern
    assert.equal(
        isPathAllowed("padbootstrap*", "padbootstrap"),
        true,
        "padbootstrap* should match padbootstrap"
    );
    assert.equal(
        isPathAllowed("padbootstrap*", "padbootstrapv1"),
        true,
        "padbootstrap* should match padbootstrapv1"
    );
    assert.equal(
        isPathAllowed("padbootstrap*", "padbootstrap/files"),
        false,
        "padbootstrap* should not match padbootstrap/files"
    );
    assert.equal(
        isPathAllowed("padbootstrap*/*", "padbootstrap/files"),
        true,
        "padbootstrap*/* should match padbootstrap/files"
    );
    assert.equal(
        isPathAllowed("padbootstrap*/files", "padbootstrapv1/files"),
        true,
        "padbootstrap*/files should not match padbootstrapv1/files (wildcard is segment-based, not partial)"
    );

    // Test wildcard edge cases
    assert.equal(
        isPathAllowed("*/*/*/*/*/*", "a/b"),
        true,
        "Many wildcards can match few segments"
    );
    assert.equal(
        isPathAllowed("a/*/b/*/c", "a/anything/b/something/c"),
        true,
        "Multiple wildcards in pattern should match corresponding segments"
    );

    // Test patterns with partial segment matches
    assert.equal(
        isPathAllowed("padbootstrap*", "padbootstrap-123"),
        true,
        "Wildcards in isPathAllowed should be segment-based, not character-based"
    );
    assert.equal(
        isPathAllowed("test*", "testuser"),
        true,
        "Asterisk as part of segment name is treated as a literal, not a wildcard"
    );
    assert.equal(
        isPathAllowed("my*app", "myapp"),
        true,
        "Asterisk in middle of segment name is treated as a literal, not a wildcard"
    );

    assert.equal(
        isPathAllowed("/", "/"),
        true,
        "Root path should match root path"
    );
    assert.equal(
        isPathAllowed("/", "/test"),
        false,
        "Root path should not match non-root path"
    );

    // Path traversal / encoded-slash bypass regression tests
    assert.equal(
        isPathAllowed("public/*", "public/../admin"),
        false,
        "Literal .. traversal out of an allowed prefix must not match"
    );
    assert.equal(
        isPathAllowed("public/*", "public%2F..%2Fadmin"),
        false,
        "Encoded-slash traversal out of an allowed prefix must not match"
    );
    assert.equal(
        isPathAllowed("public/*", "public%2f..%2fadmin%2ffile"),
        false,
        "Encoded-slash traversal is case-insensitively decoded before matching"
    );
    assert.equal(
        isPathAllowed("admin/*", "public/../admin/secret"),
        true,
        ".. traversal INTO a restricted path should still be caught by its own rule"
    );
    assert.equal(
        isPathAllowed("public/*", "public%2Ffoo"),
        true,
        "Encoded slash without traversal should still resolve and match normally"
    );
    assert.equal(
        isPathAllowed("public/*", "public/./foo"),
        true,
        "Single-dot segments are a no-op and should not affect matching"
    );
});

test("path matching with special characters", () => {
    let threw = false;
    try {
        isPathAllowed("(api*", "anything");
        isPathAllowed("a(b*", "a(bc");
        isPathAllowed("c[d*", "c[de");
        isPathAllowed("x{2}*", "x{2}y");
        isPathAllowed("a|b*", "a|bc");
        isPathAllowed("back\\slash*", "back\\slashed");
    } catch (e) {
        threw = true;
        console.error(
            "Patterns accepted by isValidUrlGlobPattern crashed the matcher:",
            e instanceof Error ? e.message : e
        );
    }
    assert.equal(
        threw,
        false,
        "Patterns with regex metacharacters must not throw"
    );

    assert.equal(
        isPathAllowed("(api*", "(api-v1"),
        true,
        "Parenthesis should be treated as a literal character"
    );
    assert.equal(
        isPathAllowed("(api*", "xapi-v1"),
        false,
        "Parenthesis should not match other characters"
    );
    assert.equal(
        isPathAllowed("a(b)*", "a(b)c"),
        true,
        "Parentheses pair should be treated as literal characters"
    );

    assert.equal(
        isPathAllowed("*.png", "image.png"),
        true,
        "Dot should match a literal dot"
    );
    assert.equal(
        isPathAllowed("*.png", "imageXpng"),
        false,
        "Dot should not act as a regex wildcard"
    );
    assert.equal(
        isPathAllowed("v1.0*", "v1.0.1"),
        true,
        "Version-like literal should match itself"
    );
    assert.equal(
        isPathAllowed("v1.0*", "v1x0-beta"),
        false,
        "Version-like literal should not match arbitrary characters"
    );

    assert.equal(
        isPathAllowed("a+b*", "a+bc"),
        true,
        "Plus should be treated as a literal character"
    );
    assert.equal(
        isPathAllowed("a+b*", "aaabc"),
        false,
        "Plus should not act as a regex quantifier"
    );

    assert.equal(
        isPathAllowed("$ref*", "$refs"),
        true,
        "Dollar sign should be treated as a literal character"
    );
    assert.equal(
        isPathAllowed("price$*", "price$100"),
        true,
        "Dollar sign mid-pattern should be treated as a literal character"
    );

    assert.equal(
        isPathAllowed("^start*", "^started"),
        true,
        "Caret should be treated as a literal character"
    );

    assert.equal(
        isPathAllowed("a|b*", "a|bc"),
        true,
        "Pipe should be treated as a literal character"
    );
    assert.equal(
        isPathAllowed("a|b*", "a"),
        false,
        "Pipe should not act as regex alternation"
    );

    assert.equal(
        isPathAllowed("file?*", "fileX"),
        true,
        "Question mark should still act as a single-character wildcard"
    );

    assert.equal(
        isPathAllowed("api/*", "api/" + "x/".repeat(50)),
        true,
        "Deeply nested paths should still match"
    );

    assert.equal(
        isPathAllowed("*a*b", "xaxyb"),
        true,
        "Multiple wildcards within a segment should match"
    );
    assert.equal(
        isPathAllowed("*a*b", "xaxyba"),
        false,
        "In-segment wildcard pattern must still be anchored at the end"
    );

    // a `.*`-style regex backtracks catastrophically here and never returns
    const start = Date.now();
    isPathAllowed("/" + "*a".repeat(10) + "b", "/" + "a".repeat(5000));
    isPathAllowed(
        "/" + Array(10).fill("*a*a*a*").join("/") + "/nevermatch",
        "/" + Array(25).fill("a".repeat(200)).join("/")
    );
    assert.equal(
        Date.now() - start < 1000,
        true,
        "In-segment wildcards should not backtrack exponentially"
    );
});

test("path matching with percent-encoded patterns", () => {
    // isValidUrlGlobPattern accepts percent-encoded sequences and rejects
    // raw spaces / non-ASCII, so `%20` and `%C3%A9` are the only way to write
    // a PATH rule for such a path. Badger sends the request path already
    // decoded (Go's req.URL.Path), and isPathAllowed decodes it again, so the
    // rule pattern must be decoded the same way or it can never match.
    assert.equal(
        isPathAllowed("/my%20docs/*", "/my docs/report.pdf"),
        true,
        "Percent-encoded space in pattern should match decoded request path"
    );
    assert.equal(
        isPathAllowed("/my%20docs/*", "/my%20docs/report.pdf"),
        true,
        "Percent-encoded space in pattern should match raw-encoded request path"
    );
    assert.equal(
        isPathAllowed("/caf%C3%A9", "/café"),
        true,
        "Percent-encoded UTF-8 in pattern should match decoded request path"
    );
    assert.equal(
        isPathAllowed("/my%20docs/*", "/my-docs/report.pdf"),
        false,
        "Decoded pattern must still reject a different path"
    );
});

test("block-style rules catch case and `;` path-parameter variants", () => {
    // PAN-1812: backends that match case-insensitively serve /Admin as /admin
    assert.equal(isPathAllowed("/admin/*", "/Admin/secret"), true);
    assert.equal(isPathAllowed("/admin*", "/ADMIN"), true);
    assert.equal(isPathAllowed("/Admin/*", "/admin/secret"), true);
    assert.equal(isPathAllowed("/admin/*", "/Admin/secret", "any"), true);

    // GHSA-8w2p: Tomcat drops `;` path parameters and then resolves dot
    // segments, so these all reach /admin/index.html
    assert.equal(isPathAllowed("/admin/*", "/admin;x/index.html"), true);
    assert.equal(
        isPathAllowed("/admin/*", "/public/..;/admin/index.html"),
        true
    );
    assert.equal(isPathAllowed("/admin/*", "/public//..;/admin/"), true);
    assert.equal(
        isPathAllowed("/admin/index.html", "/admin/index.html;x"),
        true
    );
    assert.equal(isPathAllowed("/admin/*", "/;x/admin/index.html"), true);

    // unrelated paths still don't match
    assert.equal(isPathAllowed("/admin/*", "/administrator/x"), false);
    assert.equal(isPathAllowed("/admin/*", "/public/x;admin"), false);
});

test("bypass-style rules match only when the raw and folded paths both match", () => {
    // still matches ordinary paths
    assert.equal(isPathAllowed("/public/*", "/public/x", "all"), true);
    assert.equal(
        isPathAllowed("/public/*", "/public/x;jsessionid=1", "all"),
        true
    );

    // GHSA-8w2p: `..;` is a parent step for Tomcat, so this is /admin/...
    assert.equal(
        isPathAllowed("/public/*", "/public/..;/admin/index.html", "all"),
        false
    );
    // folding must not make a Bypass rule wider than the raw path allows
    assert.equal(
        isPathAllowed("/public/*", "/secret/..;/public/x", "all"),
        false
    );
    assert.equal(isPathAllowed("/public/*", "/Public/x", "all"), false);
    assert.equal(isPathAllowed("/Public/*", "/public/x", "all"), false);
});

test("a second round of percent-decoding never widens a bypass rule", () => {
    // GHSA-grpq: sent as `%252e%252e`, decoded once by Go before it gets here.
    // The backend decodes once too, so it serves /admin/index.php.
    const paths = [
        "/admin/index.php/%2e%2e/%2e%2e/public/x",
        "/admin/index.php%2F..%2F..%2Fpublic/x",
        "/admin/index.php;%2F..%2F..%2Fpublic/x"
    ];
    for (const path of paths) {
        assert.equal(isPathAllowed("/public/*", path, "all"), false, path);
        assert.equal(isPathAllowed("/admin/*", path, "any"), true, path);
    }

    // a backend that does decode twice serves these from /admin
    assert.equal(
        isPathAllowed("/admin/*", "/public/%2e%2e/admin/x", "any"),
        true
    );
    assert.equal(
        isPathAllowed("/public/*", "/public/%2e%2e/admin/x", "all"),
        false
    );

    // encoded rules still match an ordinary decoded path
    assert.equal(
        isPathAllowed("/my%20docs/*", "/my docs/report.pdf", "all"),
        true
    );
    assert.equal(isPathAllowed("/public/*", "/public/100%", "all"), true);
});
