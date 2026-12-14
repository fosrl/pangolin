import { test } from "node:test";
import assert from "node:assert/strict";
import { encodePath, targetMapKey } from "./utils";

function prefixKey(resourceId: number, path: string): string {
    return targetMapKey(resourceId, path, "prefix", null, null);
}

test("encodePath handles empty input", () => {
    assert.equal(encodePath(null), "");
    assert.equal(encodePath(undefined), "");
    assert.equal(encodePath(""), "");
});

test("encodePath hex-encodes only non-alphanumeric characters", () => {
    assert.equal(encodePath("/"), "2f");
    assert.equal(encodePath("/api"), "2fapi");
    assert.equal(encodePath("/v1"), "2fv1");
    assert.equal(encodePath("abc"), "abc");
});

test("encodePath output is alphanumeric, so it is safe in Traefik names", () => {
    for (const p of [
        "/",
        "/api",
        "/a/b",
        "/a-b",
        "/a.b",
        "/complex/path/here"
    ]) {
        const e = encodePath(p);
        assert.match(e, /^[a-zA-Z0-9]+$/, `encodePath("${p}") = "${e}"`);
    }
});

test("encodePath never maps two distinct paths to the same output", () => {
    const paths = [
        "/",
        "/api",
        "/api/v1",
        "/api/v2",
        "/a/b",
        "/a-b",
        "/a.b",
        "/a_b",
        "/a b",
        "/health",
        "/health/check",
        "/admin",
        "/admin/users",
        "/api/v1/users",
        "/api/v1/posts",
        "/app",
        "/app/dashboard"
    ];
    assert.equal(new Set(paths.map(encodePath)).size, paths.length);
});

// sanitize() used to be applied to the path, which turned /a/b and /a-b (and
// /app.v2, /app/v2, /app-v2) into the same router and merged their targets.
test("targetMapKey separates paths that differ only in punctuation", () => {
    assert.notEqual(prefixKey(1, "/a/b"), prefixKey(1, "/a-b"));
    assert.notEqual(prefixKey(1, "/api/v1"), prefixKey(1, "/api-v1"));
    const threeWay = ["/app.v2", "/app/v2", "/app-v2"].map((p) =>
        prefixKey(1, p)
    );
    assert.equal(new Set(threeWay).size, 3);
    const special = ["/api?foo", "/api#bar", "/api%20baz", "/api+qux"].map(
        (p) => prefixKey(1, p)
    );
    assert.equal(new Set(special).size, special.length);
});

test("targetMapKey separates resources, match types and rewrites", () => {
    assert.notEqual(prefixKey(1, "/api"), prefixKey(2, "/api"));
    assert.notEqual(
        targetMapKey(1, "/api", "exact", null, null),
        targetMapKey(1, "/api", "prefix", null, null)
    );
    assert.notEqual(
        targetMapKey(1, "/api", "prefix", null, null),
        targetMapKey(1, "/api", "prefix", "/backend", "prefix")
    );
});

test("targetMapKey is just the resource id when there is no path config", () => {
    assert.equal(targetMapKey(7, null, null, null, null), "7");
});
