import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { authenticated, unauthenticated } from "#dynamic/routers/integration";
import { createIntegrationApiApp } from "./integrationApiServer";
import {
    buildOperationCatalog,
    operationKey,
    servedOperations
} from "./mcp/operations";

/**
 * The integration API's OpenAPI document lists only what its routers serve,
 * the same operations the MCP catalog (and `pangolin api`) offers.
 */

let server: Server;
let spec: any;

before(async () => {
    // don't write openapi.yaml into the app directory
    process.env.DISABLE_GEN_OPENAPI = "true";
    const app = express();
    app.use("/v1", createIntegrationApiApp("/v1"));
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const port = (server.address() as AddressInfo).port;
    spec = await (
        await fetch(`http://127.0.0.1:${port}/v1/openapi.json`)
    ).json();
});

after(async () => {
    await new Promise((resolve) => server?.close(resolve));
});

const METHODS = ["get", "put", "post", "delete", "patch"];

function specOperations(): string[] {
    return Object.entries(spec.paths as Record<string, any>).flatMap(
        ([path, item]) =>
            Object.keys(item)
                .filter((m) => METHODS.includes(m))
                .map((m) => operationKey(m, path))
    );
}

describe("integration API OpenAPI document", () => {
    test("lists only operations the integration routers serve", () => {
        const served = servedOperations(authenticated, unauthenticated);
        const ops = specOperations();
        assert.ok(ops.length > 100);
        const extra = ops.filter(
            (k) =>
                !served(k as any) &&
                !["GET /", "GET /openapi.json", "GET /openapi.yaml"].includes(k)
        );
        assert.deepEqual(extra, []);
    });

    test("leaves out routes only the dashboard API serves", () => {
        // registered in OpenAPI by the dashboard's org list
        assert.equal(spec.paths["/admin/orgs"], undefined);
    });

    test("covers every operation MCP can call", () => {
        const ops = new Set(specOperations());
        const missing = buildOperationCatalog(authenticated)
            .all()
            .map((op) => op.key)
            .filter((k) => !ops.has(k));
        assert.deepEqual(missing, []);
    });
});
