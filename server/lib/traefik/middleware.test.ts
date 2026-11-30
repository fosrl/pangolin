import { test } from "node:test";
import assert from "node:assert/strict";
import { rewriteRequestPath } from "./middleware";

test("rewriteRequestPath", () => {
    // no rewrite configured
    assert.equal(
        rewriteRequestPath("/a/b", "/a", "prefix", null, null),
        "/a/b",
        "no rewrite type"
    );

    // exact rewrite
    assert.equal(
        rewriteRequestPath("/old", "/old", "exact", "/new", "exact"),
        "/new",
        "exact -> exact"
    );
    assert.equal(
        rewriteRequestPath("/old/x", "/old", "exact", "/new", "exact"),
        "/old/x",
        "exact rewrite only on exact match"
    );
    assert.equal(
        rewriteRequestPath("/old", "/old", "exact", "new", "exact"),
        "/new",
        "leading slash added to rewrite"
    );
    assert.equal(
        rewriteRequestPath("/anything", null, null, "/new", "exact"),
        "/new",
        "no match path + exact rewrite replaces path"
    );

    // prefix rewrite
    assert.equal(
        rewriteRequestPath("/old/a/b", "/old", "prefix", "/new", "prefix"),
        "/new/a/b",
        "prefix -> prefix keeps rest"
    );
    assert.equal(
        rewriteRequestPath("/old", "/old", "prefix", "/new", "prefix"),
        "/new",
        "prefix -> prefix bare"
    );
    assert.equal(
        rewriteRequestPath("/old", "/old", "exact", "/new", "prefix"),
        "/new",
        "exact -> prefix"
    );
    assert.equal(
        rewriteRequestPath(
            "/api/v1/users",
            "^/api/v1/(.*)",
            "regex",
            "/v2/$1",
            "prefix"
        ),
        "/v2/users",
        "regex -> prefix uses capture"
    );

    // regex rewrite
    assert.equal(
        rewriteRequestPath(
            "/blog/2020/post",
            "^/blog/(\\d+)/(.*)$",
            "regex",
            "/archive/$2-$1",
            "regex"
        ),
        "/archive/post-2020",
        "regex -> regex"
    );
    assert.equal(
        rewriteRequestPath("/old/x", "/old", "prefix", "/new$1", "regex"),
        "/new/x",
        "prefix -> regex has (.*) capture"
    );
    assert.equal(
        rewriteRequestPath("/old", "/old", "exact", "/new", "regex"),
        "/new",
        "exact -> regex"
    );

    // stripPrefix
    assert.equal(
        rewriteRequestPath("/old/a", "/old", "prefix", null, "stripPrefix"),
        "/a",
        "stripPrefix"
    );
    assert.equal(
        rewriteRequestPath("/old", "/old", "prefix", null, "stripPrefix"),
        "/",
        "stripPrefix to root"
    );
    assert.equal(
        rewriteRequestPath("/old/a", "/old", "prefix", "/new", "stripPrefix"),
        "/new/a",
        "stripPrefix + addPrefix"
    );
    assert.equal(
        rewriteRequestPath("/old", "/old", "exact", null, "stripPrefix"),
        "/",
        "stripPrefix exact"
    );
    // Same result the replacePathRegex middleware produces for this config
    // (regex `^/old` -> `/`), quirky double slash included.
    assert.equal(
        rewriteRequestPath("/old/a", "^/old", "regex", null, "stripPrefix"),
        "//a",
        "stripPrefix regex mirrors Traefik"
    );
    assert.equal(
        rewriteRequestPath("/old/a", "^/old/", "regex", null, "stripPrefix"),
        "/a",
        "stripPrefix regex with trailing slash"
    );
    assert.equal(
        rewriteRequestPath("/a/b", null, null, null, "stripPrefix"),
        "/a/b",
        "stripPrefix without match path is a no-op"
    );
});
