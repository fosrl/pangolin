import { Router } from "express";
import * as yaml from "js-yaml";
import config from "@server/lib/config";
import { authenticated, unauthenticated } from "#dynamic/routers/external";
import {
    getOpenApiDocument,
    type OpenApiDocument
} from "@server/lib/openapi/document";
import { buildExternalOpenApiDocument } from "@server/lib/openapi/externalDocument";

/**
 * Serves the OpenAPI document for the dashboard API at /api/v1/openapi.json
 * and /api/v1/openapi.yaml, without authentication. It lists the
 * documented operations this API serves, so the CLI can tell people and
 * agents which endpoints exist and what they take.
 */
export const externalOpenApiRouter = Router();

let document: OpenApiDocument | undefined;

// Built on first use, once every route module has registered its path.
function externalDocument(): OpenApiDocument {
    document ??= buildExternalOpenApiDocument(getOpenApiDocument(), {
        routers: [externalOpenApiRouter, unauthenticated, authenticated],
        sessionCookieName: config.getRawConfig().server.session_cookie_name
    });
    return document;
}

externalOpenApiRouter.get("/openapi.json", (_req, res) => {
    res.json(externalDocument());
});

externalOpenApiRouter.get("/openapi.yaml", (_req, res) => {
    res.type("application/yaml").send(yaml.dump(externalDocument()));
});
