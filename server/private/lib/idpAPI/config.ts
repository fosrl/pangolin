/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import { decrypt, encrypt } from "@server/lib/crypto";
import config from "@server/lib/config";
import logger from "@server/logger";
import { fromError } from "zod-validation-error";
import {
    IDP_API_CONFIG_SECRET_KEYS,
    idpAPIConfigSchemas,
    variantRequiresIDPAPIConfig,
    type IDPAPIVariant
} from "@app/lib/idpApiConfig";

export function decryptIDPAPIConfig(
    encrypted: string | null
): Record<string, unknown> | null {
    if (!encrypted) return null;
    try {
        return JSON.parse(
            decrypt(encrypted, config.getRawConfig().server.secret!)
        );
    } catch (e) {
        logger.error("Directory sync: failed to decrypt stored config", e);
        return null;
    }
}

/** The secret field of each variant's config, never sent back to the browser. */
const API_CONFIG_SECRETS = {
    google: { field: "serviceAccountKey", label: "service account key" },
    jumpcloud: {
        field: "clientSecret",
        label: "service account client secret"
    },
    okta: {
        field: "privateKey",
        label: "Okta Private Key"
    }
} satisfies Record<
    keyof typeof idpAPIConfigSchemas,
    { field: string; label: string }
>;

type ResolveResult =
    // `value` undefined = leave the stored column untouched
    // `value` null = clear the stored column (the key was removed)
    | { success: true; value: string | null | undefined }
    | { success: false; error: string };

/**
 * Validates the directory sync config sent for `variant` and returns the encrypted
 * value to store. A secret omitted from `incomingApiConfig` (Google service account key,
 * JumpCloud client secret) is kept from the stored config. A secret sent as `null` removes it:
 * the stored config is cleared, which needs the API integration off (or a new key).
 */
export function resolveIDPAPIConfig({
    variant,
    incomingApiConfig,
    existingEncryptedApiConfig,
    apiIntegrationEnabled
}: {
    variant: IDPAPIVariant;
    incomingApiConfig: Record<string, unknown> | undefined;
    existingEncryptedApiConfig: string | null;
    apiIntegrationEnabled: boolean;
}): ResolveResult {
    if (!variantRequiresIDPAPIConfig(variant)) {
        return { success: true, value: undefined };
    }

    const secretKey = IDP_API_CONFIG_SECRET_KEYS[variant];
    const existing = decryptIDPAPIConfig(existingEncryptedApiConfig);
    const { field, label } = API_CONFIG_SECRETS[variant];
    const secretRemoved = incomingApiConfig?.[field] === null;
    const merged: Record<string, unknown> | null = incomingApiConfig
        ? {
              ...incomingApiConfig,
              [field]: secretRemoved
                  ? undefined
                  : (incomingApiConfig[field] ?? existing?.[field])
          }
        : existing;

    if (!merged?.[field]) {
        if (apiIntegrationEnabled) {
            return {
                success: false,
                error: `A ${label} is required to enable the API integration`
            };
        }
        // removed: the config is useless without its secret, clear it.
        // Otherwise nothing worth storing yet
        return {
            success: true,
            value:
                secretRemoved && existingEncryptedApiConfig ? null : undefined
        };
    }

    if (!incomingApiConfig) {
        return { success: true, value: undefined };
    }

    const parsed = idpAPIConfigSchemas[variant].safeParse(merged);
    if (!parsed.success) {
        return { success: false, error: fromError(parsed.error).toString() };
    }

    return {
        success: true,
        value: encrypt(
            JSON.stringify(parsed.data),
            config.getRawConfig().server.secret!
        )
    };
}
