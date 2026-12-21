import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Router } from "express";
import {
    buildExternalOpenApiDocument,
    routersHandle,
    samplePath,
    CSRF_HEADER,
    SESSION_AUTH
} from "./externalDocument";
import type { OpenApiDocument } from "./document";

const noop = () => {};

function routers() {
    const unauthenticated = Router();
    unauthenticated.get("/", noop);
    const auth = Router();
    auth.post("/login", noop);
    unauthenticated.use("/auth", auth);

    const authenticated = Router();
    authenticated.use(noop); // middleware without a path
    authenticated.get("/org/:orgId/sites", noop);
    authenticated.get("/org/:orgId/site/:niceId", noop);
    authenticated.put(
        ["/org/:orgId/site-resource", "/org/:orgId/private-resource"],
        noop
    );
    authenticated.post("/site/:siteId", noop);
    return [unauthenticated, authenticated];
}

describe("routersHandle", () => {
    const rs = routers();

    it("matches routes with parameters", () => {
        assert.equal(routersHandle(rs, "GET", "/org/acme/sites"), true);
        assert.equal(routersHandle(rs, "GET", "/org/acme/site/office"), true);
        assert.equal(routersHandle(rs, "GET", "/org/acme"), false);
    });

    it("matches every path of a route registered with several", () => {
        assert.equal(routersHandle(rs, "PUT", "/org/a/site-resource"), true);
        assert.equal(routersHandle(rs, "PUT", "/org/a/private-resource"), true);
    });

    it("checks the method", () => {
        assert.equal(routersHandle(rs, "POST", "/site/1"), true);
        assert.equal(routersHandle(rs, "DELETE", "/site/1"), false);
        assert.equal(routersHandle(rs, "PUT", "/site/1"), false);
    });

    it("follows routers mounted with a path", () => {
        assert.equal(routersHandle(rs, "POST", "/auth/login"), true);
        assert.equal(routersHandle(rs, "POST", "/login"), false);
    });

    it("does not count middleware as a route", () => {
        assert.equal(routersHandle(rs, "GET", "/anything"), false);
    });
});

describe("buildExternalOpenApiDocument", () => {
    const op = (description: string, tag: string) => ({
        description,
        tags: [tag],
        security: [{ "Bearer Auth": [] }],
        responses: {}
    });

    const base = {
        openapi: "3.0.0",
        info: { version: "v1", title: "Pangolin Integration API" },
        servers: [{ url: "/v1" }],
        tags: [
            { name: "Site" },
            { name: "Private Resource" },
            { name: "API Key" }
        ],
        components: {
            securitySchemes: {
                "Bearer Auth": { type: "http", scheme: "bearer" }
            }
        },
        paths: {
            "/org/{orgId}/sites": { get: op("List sites.", "Site") },
            "/site/{siteId}": {
                get: op("Get a site.", "Site"),
                post: op("Update a site.", "Site")
            },
            "/org/{orgId}/private-resource": {
                put: op("Create a private resource.", "Private Resource")
            },
            "/org/{orgId}/api-key": { put: op("Create an API key.", "API Key") }
        }
    } as unknown as OpenApiDocument;

    const doc = buildExternalOpenApiDocument(base, {
        routers: routers(),
        sessionCookieName: "p_session_token"
    });

    it("keeps only the operations the routers serve", () => {
        assert.deepEqual(Object.keys(doc.paths ?? {}).sort(), [
            "/org/{orgId}/private-resource",
            "/org/{orgId}/sites",
            "/site/{siteId}"
        ]);
        assert.deepEqual(Object.keys(doc.paths?.["/site/{siteId}"] ?? {}), [
            "post"
        ]);
        assert.deepEqual(
            doc.tags?.map((t) => t.name),
            ["Site", "Private Resource"]
        );
    });

    it("describes the dashboard API and its session auth", () => {
        assert.deepEqual(doc.servers, [{ url: "/api/v1" }]);
        assert.equal(doc.info.title, "Pangolin API");
        const schemes = doc.components?.securitySchemes ?? {};
        assert.deepEqual(Object.keys(schemes), [SESSION_AUTH, CSRF_HEADER]);
        assert.deepEqual(schemes[SESSION_AUTH], {
            type: "apiKey",
            in: "cookie",
            name: "p_session_token"
        });
        assert.deepEqual(doc.paths?.["/org/{orgId}/sites"]?.get?.security, [
            { [SESSION_AUTH]: [], [CSRF_HEADER]: [] }
        ]);
    });

    it("leaves the integration API document unchanged", () => {
        assert.equal(base.info.title, "Pangolin Integration API");
        assert.deepEqual(base.servers, [{ url: "/v1" }]);
        assert.ok(base.paths?.["/org/{orgId}/api-key"]);
        assert.deepEqual(base.paths?.["/site/{siteId}"]?.get?.security, [
            { "Bearer Auth": [] }
        ]);
    });
});

describe("samplePath", () => {
    it("fills placeholders", () => {
        assert.equal(
            samplePath("/org/{orgId}/site/{niceId}"),
            "/org/openapi-sample-value/site/openapi-sample-value"
        );
    });
});
