import { z } from "zod";

// Provider-specific credentials for the IdP API integration, stored encrypted in
// `idp.apiConfig`. Variants missing from `idpAPIConfigSchemas`
// reuse the OIDC client credentials.

export type IDPAPIVariant = "oidc" | "google" | "azure" | "okta" | "jumpcloud";

/**
 * The variants with an IdP API integration (JIT group fetch and directory sync).
 * Adding a provider here also needs its class in `idpAPIProviderClasses` (server).
 */
export const API_INTEGRATION_VARIANTS = [
    "google",
    "azure",
    "okta",
    "jumpcloud"
] as const;

export type APIIntegrationVariant = (typeof API_INTEGRATION_VARIANTS)[number];

export function supportsApiIntegration(
    variant: string | null | undefined
): variant is APIIntegrationVariant {
    return (API_INTEGRATION_VARIANTS as readonly string[]).includes(
        variant ?? ""
    );
}

/**
 * The token claim holding the provider's immutable user ID, which new IdPs use
 * as the identifier path (`sub` is different for every app in Entra, so Azure
 * uses `oid`).
 */
export function immutableIdentifierPath(variant: APIIntegrationVariant) {
    return variant === "azure" ? "oid" : "sub";
}

/**
 * Google and Azure IdPs created before 1.28 identify users by their email.
 * Their users can be moved to the immutable ID (see the identifier migration).
 */
export function usesLegacyIdentifier(
    variant: string | null | undefined,
    identifierPath: string | null | undefined
): boolean {
    return (
        supportsApiIntegration(variant) &&
        !!identifierPath &&
        identifierPath !== immutableIdentifierPath(variant)
    );
}

/** Refused by the IdP routes and the sync routes, see `syncBlockedByLegacyIdentifier`. */
export const LEGACY_IDENTIFIER_SYNC_ERROR =
    "This identity provider still recognizes users by their email address. Migrate it to permanent user IDs before using directory sync.";

/**
 * Directory sync needs the provider's permanent user ID: matching people by
 * email, sync can miss accounts stored under another address and create
 * second ones, which the migration then can't link. Pre-1.28 Google/Azure IdPs
 * must be migrated first.
 *
 * True when a save would leave sync on with an email identifier and either
 * turns sync on or switches the identifier back to email. A save that changes
 * neither isn't refused, so other settings still save.
 */
export function syncBlockedByLegacyIdentifier({
    variant,
    syncEnabled,
    identifierPath,
    before
}: {
    variant: string | null | undefined;
    syncEnabled: boolean;
    identifierPath: string | null | undefined;
    /** The stored values, for an update. */
    before?: {
        syncEnabled: boolean;
        identifierPath: string | null | undefined;
    };
}): boolean {
    if (!syncEnabled || !usesLegacyIdentifier(variant, identifierPath)) {
        return false;
    }
    return (
        !before ||
        !before.syncEnabled ||
        !usesLegacyIdentifier(variant, before.identifierPath)
    );
}

export const googleServiceAccountKeySchema = z.object({
    type: z.literal("service_account"),
    client_email: z.email(),
    private_key: z.string().includes("PRIVATE KEY"),
    token_uri: z.url()
});

export const googleIDPAPIConfigSchema = z.strictObject({
    serviceAccountKey: googleServiceAccountKeySchema,
    /** Admin to impersonate with domain-wide delegation, omitted when the service account has an admin role. */
    adminEmail: z.email().optional(),
    /** Workspace customer ID, defaults to `my_customer` when omitted. */
    customerId: z.string().nonempty().optional()
});

export type GoogleIDPAPIConfig = z.output<typeof googleIDPAPIConfigSchema>;

/**
 * Okta API service app, authenticated with a client credentials grant signed by
 * its private key (`private_key_jwt`).
 */
export const oktaIDPAPIConfigSchema = z.strictObject({
    /** Client ID of the API service app (not the OIDC app). */
    clientId: z.string().nonempty(),
    /** PEM private key of the key pair registered on the service app. */
    privateKey: z.string().includes("PRIVATE KEY"),
    /** `kid` of the public key in Okta, sent in the client assertion header. */
    keyId: z.string().nonempty().optional()
});

export type OktaIDPAPIConfig = z.output<typeof oktaIDPAPIConfigSchema>;

/** Credentials of the JumpCloud service account, separate from the OIDC application's. */
export const jumpcloudIDPAPIConfigSchema = z.strictObject({
    clientId: z.string().trim().nonempty(),
    clientSecret: z.string().trim().nonempty(),
    /**
     * Organization to read, sent as `x-org-id`. Only needed when the service
     * account is in a multi-tenant portal (MTP) with access to several orgs.
     */
    orgId: z.string().trim().nonempty().optional()
});

export type JumpcloudIDPAPIConfig = z.output<
    typeof jumpcloudIDPAPIConfigSchema
>;

export const idpAPIConfigSchemas = {
    google: googleIDPAPIConfigSchema,
    okta: oktaIDPAPIConfigSchema,
    jumpcloud: jumpcloudIDPAPIConfigSchema
} satisfies Partial<Record<IDPAPIVariant, z.ZodType>>;

/** The secret field of each config: omitted on update keeps the stored one, `null` removes it. */
export const IDP_API_CONFIG_SECRET_KEYS = {
    google: "serviceAccountKey",
    okta: "privateKey",
    jumpcloud: "clientSecret"
} as const satisfies Record<keyof typeof idpAPIConfigSchemas, string>;

export function variantRequiresIDPAPIConfig(
    variant: IDPAPIVariant
): variant is keyof typeof idpAPIConfigSchemas {
    return variant in idpAPIConfigSchemas;
}

/** Non-secret view of the stored config, safe to send to the browser. */
export type RedactedIDPAPIConfig = {
    serviceAccountEmail?: string;
    adminEmail?: string;
    customerId?: string;
    /** Okta: client ID of the API service app, set when a private key is stored. */
    oktaClientId?: string;
    oktaKeyId?: string;
    /** JumpCloud service account. */
    clientId?: string;
    jumpcloudOrgId?: string;
};

export function redactIDPAPIConfig(
    variant: IDPAPIVariant,
    config: unknown
): RedactedIDPAPIConfig | null {
    switch (variant) {
        case "google": {
            const parsed = googleIDPAPIConfigSchema.safeParse(config);
            if (!parsed.success) return null;
            return {
                serviceAccountEmail: parsed.data.serviceAccountKey.client_email,
                adminEmail: parsed.data.adminEmail,
                customerId: parsed.data.customerId
            };
        }
        case "okta": {
            const parsed = oktaIDPAPIConfigSchema.safeParse(config);
            if (!parsed.success) return null;
            return {
                oktaClientId: parsed.data.clientId,
                oktaKeyId: parsed.data.keyId
            };
        }
        case "jumpcloud": {
            const parsed = jumpcloudIDPAPIConfigSchema.safeParse(config);
            if (!parsed.success) return null;
            return {
                clientId: parsed.data.clientId,
                jumpcloudOrgId: parsed.data.orgId
            };
        }
        default: {
            return null;
        }
    }
}

/** Parse the pasted service account JSON key, returns `null` when invalid. */
export function parseGoogleServiceAccountKey(raw: string) {
    try {
        const parsed = googleServiceAccountKeySchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** Save-payload fields the API integration test runs on (see `idpApiDraftSchema`). */
export const IDP_API_DRAFT_KEYS = [
    "clientId",
    "clientSecret",
    "authUrl",
    "tokenUrl",
    "apiConfig"
] as const;

/** Save-payload fields the sync preview of a global IdP runs on. */
export const GLOBAL_IDP_SYNC_DRAFT_KEYS = [
    ...IDP_API_DRAFT_KEYS,
    "identifierPath",
    "directorySyncDeletions"
] as const;

/** Save-payload fields the sync preview of an org IdP runs on (connection + the org's mappings). */
export const ORG_IDP_SYNC_DRAFT_KEYS = [
    ...GLOBAL_IDP_SYNC_DRAFT_KEYS,
    "roleMapping",
    "syncRoleMapping",
    "orgMapping",
    "syncOrgMapping",
    "mappingsLinked",
    "createMissingRoles",
    "syncCreateMissingRoles"
] as const;

/** The draft fields of an IdP save payload, sent to preview or test unsaved settings. */
export function pickIdpDraft(
    payload: Record<string, unknown>,
    keys: readonly string[]
): Record<string, unknown> {
    return Object.fromEntries(
        keys
            .filter((key) => payload[key] !== undefined)
            .map((key) => [key, payload[key]])
    );
}
