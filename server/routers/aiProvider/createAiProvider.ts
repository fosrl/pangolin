import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { aiProviders, db } from "@server/db";
import response from "@server/lib/response";
import HttpCode from "@server/types/HttpCode";
import createHttpError from "http-errors";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import { OpenAPITags, registry } from "@server/openApi";
import { encrypt } from "@server/lib/crypto";
import config from "@server/lib/config";
import {
    resolveAiProviderCreateFields,
    resolveCapabilitiesForCreate,
    serializeAiProviderHeaders
} from "@server/lib/aiProviderDefaults";
import type { CreateOrEditAiProviderResponse } from "@server/routers/aiProvider/types";
import { toPublicAiProvider } from "@server/routers/aiProvider/types";
import {
    aiAuthTypeSchema,
    aiCapabilitiesSchema,
    aiProviderHeadersSchema,
    aiProviderTypeSchema,
    aiRoutingModeSchema,
    refineProviderUpstreamFields
} from "@server/routers/aiProvider/validation";
import { serializeCapabilities } from "@server/lib/aiCapabilities";
import {
    computeApiKeyLastChars,
    validateAiProviderCredential
} from "@server/lib/aiProviderCredentials";
import { getUniqueProviderName, getUniqueResourceName } from "@server/db/names";
import {
    assertSafeOutboundUrl,
    OutboundUrlError
} from "@server/lib/outboundUrlGuard";

const paramsSchema = z.strictObject({
    orgId: z.string().nonempty()
});

const bodySchema = z
    .strictObject({
        name: z.string().nonempty(),
        type: aiProviderTypeSchema,
        upstreamUrl: z.url().optional().nullable(),
        apiKey: z.string().optional(),
        authType: aiAuthTypeSchema.optional(),
        routingMode: aiRoutingModeSchema.optional(),
        capabilities: aiCapabilitiesSchema.optional(),
        discoverModels: z.boolean().optional(),
        headers: aiProviderHeadersSchema,
        skipTlsVerification: z.boolean().optional(),
        dropUnsupportedParams: z
            .boolean()
            .optional()
            .describe(
                "Drop request parameters the upstream API doesn't support when translating between API formats, instead of rejecting the request. Defaults to true."
            ),
        enabled: z.boolean().optional()
    })
    .superRefine((data, ctx) => {
        refineProviderUpstreamFields(data, ctx);
    });

registry.registerPath({
    method: "put",
    path: "/org/{orgId}/ai-provider",
    description: "Create an AI provider for an organization.",
    tags: [OpenAPITags.AiProvider],
    request: {
        params: paramsSchema,
        body: {
            content: {
                "application/json": {
                    schema: bodySchema
                }
            }
        }
    },
    responses: {
        201: {
            description: "Successful response"
        }
    }
});

export async function createAiProvider(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = paramsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }

        const parsedBody = bodySchema.safeParse(req.body);
        if (!parsedBody.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedBody.error).toString()
                )
            );
        }

        const { orgId } = parsedParams.data;
        const {
            name,
            type,
            upstreamUrl,
            apiKey,
            authType,
            routingMode,
            capabilities,
            discoverModels,
            headers,
            skipTlsVerification,
            dropUnsupportedParams,
            enabled
        } = parsedBody.data;

        if (upstreamUrl) {
            try {
                await assertSafeOutboundUrl(upstreamUrl);
            } catch (error) {
                if (error instanceof OutboundUrlError) {
                    return next(
                        createHttpError(HttpCode.BAD_REQUEST, error.message)
                    );
                }
                throw error;
            }
        }

        const resolved = resolveAiProviderCreateFields({
            type,
            upstreamUrl,
            authType,
            routingMode
        });

        if (apiKey) {
            const credentialError = validateAiProviderCredential(
                resolved.authType,
                apiKey
            );
            if (credentialError) {
                return next(
                    createHttpError(HttpCode.BAD_REQUEST, credentialError)
                );
            }
        }

        const key = config.getRawConfig().server.secret!;
        const encryptedApiKey = apiKey ? encrypt(apiKey, key) : null;
        const apiKeyLastChars = apiKey
            ? computeApiKeyLastChars(resolved.authType, apiKey)
            : null;
        const now = Date.now();
        const resolvedCapabilities = resolveCapabilitiesForCreate({
            type,
            capabilities
        });

        if (resolvedCapabilities.length === 0) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    "At least one capability is required"
                )
            );
        }

        const niceId = await getUniqueProviderName(orgId);

        const [provider] = await db
            .insert(aiProviders)
            .values({
                orgId,
                name,
                niceId,
                type,
                upstreamUrl: resolved.upstreamUrl,
                apiKey: encryptedApiKey,
                apiKeyLastChars,
                authType: resolved.authType,
                routingMode: resolved.routingMode,
                capabilities: serializeCapabilities(resolvedCapabilities),
                // Discovery reads the upstream over HTTP, which target routing
                // does not have.
                discoverModels:
                    (discoverModels ?? false) &&
                    resolved.routingMode !== "target",
                headers: serializeAiProviderHeaders(headers, key),
                skipTlsVerification: skipTlsVerification ?? false,
                dropUnsupportedParams: dropUnsupportedParams ?? true,
                enabled: enabled ?? true,
                createdAt: now,
                updatedAt: now
            })
            .returning();

        return response<CreateOrEditAiProviderResponse>(res, {
            data: {
                provider: toPublicAiProvider(provider, { includeApiKey: true })
            },
            success: true,
            error: false,
            message: "AI provider created successfully",
            status: HttpCode.CREATED
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}
