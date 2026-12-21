import { OpenApiGeneratorV3 } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";
import { registry, openApiTags } from "@server/openApi";
import { stripIntegerBounds } from "./stripIntegerBounds";

export type OpenApiDocument = ReturnType<
    OpenApiGeneratorV3["generateDocument"]
>;

export const BEARER_AUTH = "Bearer Auth";

let cached: OpenApiDocument | undefined;

/**
 * The OpenAPI document for every route registered in the registry, as the
 * integration API serves it (bearer API key auth, under /v1).
 *
 * Registering the shared paths and security changes the registry, so the
 * document is built once and reused. Callers that change it must copy it
 * first.
 */
export function getOpenApiDocument(): OpenApiDocument {
    if (cached) {
        return cached;
    }

    const bearerAuth = registry.registerComponent(
        "securitySchemes",
        BEARER_AUTH,
        {
            type: "http",
            scheme: "bearer"
        }
    );

    registry.registerPath({
        method: "get",
        path: "/",
        description: "Health check",
        tags: [],
        request: {},
        responses: {}
    });

    registry.registerPath({
        method: "get",
        path: "/openapi.json",
        description: "Get OpenAPI specification as JSON",
        tags: [],
        request: {},
        responses: {
            "200": {
                description: "OpenAPI specification as JSON",
                content: {
                    "application/json": {
                        schema: {
                            type: "object"
                        }
                    }
                }
            }
        }
    });

    registry.registerPath({
        method: "get",
        path: "/openapi.yaml",
        description: "Get OpenAPI specification as YAML",
        tags: [],
        request: {},
        responses: {
            "200": {
                description: "OpenAPI specification as YAML",
                content: {
                    "application/yaml": {
                        schema: {
                            type: "string"
                        }
                    }
                }
            }
        }
    });

    for (const def of registry.definitions) {
        if (def.type === "route") {
            def.route.security = [
                {
                    [bearerAuth.name]: []
                }
            ];

            // Ensure every route has a generic JSON response schema so Swagger UI can render responses
            const existingResponses = def.route.responses;
            const hasExistingResponses =
                existingResponses && Object.keys(existingResponses).length > 0;

            if (!hasExistingResponses) {
                def.route.responses = {
                    "200": {
                        description: "Successful response",
                        content: {
                            "application/json": {
                                schema: z.object({
                                    data: z
                                        .record(z.string(), z.any())
                                        .nullable(),
                                    success: z.boolean(),
                                    error: z.boolean(),
                                    message: z.string(),
                                    status: z.number()
                                })
                            }
                        }
                    }
                };
            }
        }
    }

    const generator = new OpenApiGeneratorV3(registry.definitions);

    cached = stripIntegerBounds(
        generator.generateDocument({
            openapi: "3.0.0",
            info: {
                version: "v1",
                title: "Pangolin Integration API"
            },
            servers: [{ url: "/v1" }],
            tags: openApiTags
        })
    );

    return cached;
}
