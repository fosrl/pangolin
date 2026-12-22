import { z } from "zod";
import { idpAPIConfigSchemas } from "@app/lib/idpApiConfig";
import { azureUrls, oktaUrls } from "@app/lib/idpProviderUrls";
import {
    JUMPCLOUD_REGIONS,
    jumpcloudUrls
} from "@server/lib/idp/jumpcloudRegions";
import {
    postLogoutRedirectUri,
    resolveEndSessionUrl
} from "@server/lib/idp/endSessionUrl";
import type { OidcIdpVariant } from "@server/lib/idp/oidcClientDefaults";
import { ApiError } from "../apiCaller";
import type { OperationCatalog, OperationKey } from "../operations";
import {
    compact,
    dashboardLink,
    defineTool,
    hasServerAccess,
    type AnyTool,
    type ToolContext
} from "../tool";
import { operationTool } from "./factory";

const DOCS = {
    overview: "https://docs.pangolin.net/manage/identity-providers/add-an-idp",
    google: "https://docs.pangolin.net/manage/identity-providers/google",
    azure: "https://docs.pangolin.net/manage/identity-providers/azure",
    okta: "https://docs.pangolin.net/manage/identity-providers/okta",
    jumpcloud: "https://docs.pangolin.net/manage/identity-providers/jumpcloud",
    oidc: "https://docs.pangolin.net/manage/identity-providers/openid-connect",
    autoProvisioning:
        "https://docs.pangolin.net/manage/identity-providers/auto-provisioning",
    jmespath: "https://docs.pangolin.net/manage/identity-providers/jmespath",
    directorySync:
        "https://docs.pangolin.net/manage/identity-providers/directory-sync",
    testing: "https://docs.pangolin.net/manage/identity-providers/testing",
    signOut: "https://docs.pangolin.net/manage/identity-providers/sign-out"
};

/** after a create tool: how to turn on signing out of the IdP too */
const SIGN_OUT_TEXT =
    "To also sign users out of the provider when they log out of Pangolin, use set_idp_sign_out afterwards.";

/** org IdPs: Cloud and Enterprise with identity_provider_mode "org" */
const ORG_CREATE: OperationKey = "PUT /org/{orgId}/idp/oidc";
const ORG_LIST: OperationKey = "GET /org/{orgId}/idp";
const ORG_GET: OperationKey = "GET /org/{orgId}/idp/{idpId}";
const ORG_UPDATE: OperationKey = "POST /org/{orgId}/idp/{idpId}/oidc";
const ORG_DELETE: OperationKey = "DELETE /org/{orgId}/idp/{idpId}";
const ORG_SYNC: OperationKey = "POST /org/{orgId}/idp/{idpId}/sync";
const ORG_TEST_API: OperationKey =
    "POST /org/{orgId}/idp/{idpId}/api-integration/test";
/** global IdPs: managed server-wide (root API key or server admin access) */
const GLOBAL_CREATE: OperationKey = "PUT /idp/oidc";
const GLOBAL_LIST: OperationKey = "GET /idp";
const GLOBAL_GET: OperationKey = "GET /idp/{idpId}";
const GLOBAL_UPDATE: OperationKey = "POST /idp/{idpId}/oidc";
const GLOBAL_DELETE: OperationKey = "DELETE /idp/{idpId}";
const GLOBAL_SYNC: OperationKey = "POST /idp/{idpId}/sync";
const GLOBAL_TEST_API: OperationKey = "POST /idp/{idpId}/api-integration/test";
const GLOBAL_POLICY: OperationKey = "PUT /idp/{idpId}/org/{orgId}";
const GLOBAL_POLICY_UPDATE: OperationKey = "POST /idp/{idpId}/org/{orgId}";
const GLOBAL_POLICY_LIST: OperationKey = "GET /idp/{idpId}/org";
const GLOBAL_POLICY_DELETE: OperationKey = "DELETE /idp/{idpId}/org/{orgId}";
const GLOBAL_TEST_LINK: OperationKey = "PUT /idp/{idpId}/oidc/test-links";
const GLOBAL_TEST_LINK_GET: OperationKey =
    "GET /idp/{idpId}/oidc/test-links/{linkId}";
const GLOBAL_TEST_LATEST: OperationKey =
    "GET /idp/{idpId}/oidc/test-results/latest";
const ORG_TEST_LINK: OperationKey =
    "PUT /org/{orgId}/idp/{idpId}/oidc/test-links";
const ORG_TEST_LINK_GET: OperationKey =
    "GET /org/{orgId}/idp/{idpId}/oidc/test-links/{linkId}";
const ORG_TEST_LATEST: OperationKey =
    "GET /org/{orgId}/idp/{idpId}/oidc/test-results/latest";
const ORG_DIRECTORY_USER: OperationKey =
    "GET /org/{orgId}/idp/{idpId}/directory-user";
const ORG_IMPORT: OperationKey = "POST /org/{orgId}/idp/{idpId}/import";
const ORG_UNLINK: OperationKey = "DELETE /org/{orgId}/idp/{idpId}/association";

const SCOPE_TEXT =
    "On Pangolin Cloud and on Enterprise servers in org IdP mode, the IdP belongs to the organization (orgId). Otherwise (always on Community Edition) IdPs are global, managed with a root API key, or a server admin signed in with server admin access, and the organization's mappings are set as a policy on it.";

/** is this the error the org routes return when the server uses global IdPs */
function isGlobalModeError(e: unknown) {
    return (
        e instanceof ApiError &&
        e.status === 400 &&
        /identity provider mode/i.test(e.message)
    );
}

function commonInput(c: OperationCatalog) {
    return {
        orgId: z
            .string()
            .optional()
            .describe(
                "The organization the IdP is for. Required for organization IdPs; for global IdPs, the organization to add a provisioning policy to."
            ),
        name: c
            .field(GLOBAL_CREATE, "name")
            .describe("Name shown on the sign-in button."),
        clientId: c
            .field(GLOBAL_CREATE, "clientId")
            .describe(
                "OAuth client ID from the provider. Can be set later with update_identity_provider; sign-in works once it is."
            ),
        clientSecret: c
            .field(GLOBAL_CREATE, "clientSecret")
            .describe("OAuth client secret from the provider."),
        autoProvision: c
            .field(GLOBAL_CREATE, "autoProvision")
            .describe(
                `Create users automatically at first sign-in, placed by roleMapping (just-in-time provisioning). Docs: ${DOCS.autoProvisioning}`
            ),
        allowManualProvisioning: c.field(
            GLOBAL_CREATE,
            "allowManualProvisioning"
        ),
        roleMapping: c
            .field(GLOBAL_POLICY, "roleMapping")
            .describe(
                `JMESPath expression over the user's claims that returns the role name(s) to give, e.g. "'Member'" or "contains(groupNames, 'Engineering') && 'Engineering' || 'Member'". Docs: ${DOCS.jmespath}`
            ),
        orgMapping: c
            .field(GLOBAL_POLICY, "orgMapping")
            .describe(
                "JMESPath expression deciding whether the user joins the organization (global IdPs and shared IdPs)."
            ),
        createMissingRoles: c.field(GLOBAL_POLICY, "createMissingRoles")
    };
}

type CommonInput = {
    orgId?: string;
    name: string;
    clientId?: string;
    clientSecret?: string;
    autoProvision?: boolean;
    allowManualProvisioning?: boolean;
    roleMapping?: string;
    orgMapping?: string | null;
    createMissingRoles?: boolean;
};

async function createIdp(
    ctx: ToolContext,
    input: CommonInput,
    body: Record<string, unknown>
) {
    const mapping = compact({
        roleMapping: input.roleMapping,
        orgMapping: input.orgMapping,
        createMissingRoles: input.createMissingRoles
    });
    const common = compact({
        name: input.name,
        clientId: input.clientId,
        clientSecret: input.clientSecret,
        autoProvision: input.autoProvision,
        allowManualProvisioning: input.allowManualProvisioning,
        ...body
    });

    if (input.orgId && ctx.catalog.has(ORG_CREATE)) {
        try {
            const created = await ctx.api.call(ORG_CREATE, {
                params: { orgId: input.orgId },
                body: { ...common, ...mapping }
            });
            return {
                scope: "organization",
                idpId: created.idpId,
                redirectUrl: created.redirectUrl,
                next: nextSteps(input),
                dashboard: dashboardLink(
                    ctx,
                    `/${input.orgId}/settings/idp/${created.idpId}`
                )
            };
        } catch (e) {
            if (!isGlobalModeError(e)) throw e;
        }
    }

    if (!hasServerAccess(ctx.key)) {
        throw new Error(
            ctx.key.user
                ? "This server uses global identity providers, which only server admins can manage. If you are one, connect again and tick Server admin access when you allow the client."
                : "This server uses global identity providers, which need a root API key (this key is scoped to organizations)."
        );
    }
    const created = await ctx.api.call(GLOBAL_CREATE, { body: common });
    let policy: unknown;
    if (input.orgId) {
        policy = await ctx.api
            .call(GLOBAL_POLICY, {
                params: { idpId: created.idpId, orgId: input.orgId },
                body: mapping
            })
            .then(() => `added a provisioning policy for ${input.orgId}`)
            .catch(
                (e: Error) =>
                    `IdP created, but adding the policy for ${input.orgId} failed: ${e.message}`
            );
    }
    return {
        scope: "global",
        idpId: created.idpId,
        redirectUrl: created.redirectUrl,
        policy,
        next: nextSteps(input),
        dashboard: dashboardLink(ctx, `/admin/idp/${created.idpId}`)
    };
}

function nextSteps(input: CommonInput) {
    const steps = [
        "Register redirectUrl as an allowed redirect/callback URL in the provider's OAuth app.",
        `Sign in with a test link (dashboard: IdP > Test & Debug) to check the claims and mappings. Docs: ${DOCS.testing}`
    ];
    if (!input.clientId) {
        steps.unshift(
            "Set the OAuth client ID and secret with update_identity_provider; sign-in doesn't work until then."
        );
    }
    if (!input.autoProvision) {
        steps.push(
            "Users must be added before they can sign in (create_idp_user), or turn on autoProvision with a roleMapping."
        );
    }
    return steps;
}

const createOps = {
    operations: [GLOBAL_CREATE, GLOBAL_POLICY] as OperationKey[],
    optionalOperations: [ORG_CREATE] as OperationKey[]
};

const createGoogleIdp = defineTool({
    name: "create_google_idp",
    title: "Add Google Workspace sign-in",
    description: `Let users sign in with their Google Workspace accounts. Create an OAuth client (type "Web application") in Google Cloud Console, then pass its client ID and secret; Google's endpoints and the permanent user ID (sub) are set for you. Optionally connect the Admin SDK (directoryApi: a service account key with domain-wide delegation) for group-based roles and directory sync. Returns the redirect URL to register on the OAuth client. ${SCOPE_TEXT} The Google type needs Cloud or Enterprise. Docs: ${DOCS.google}`,
    kind: "write",
    ...createOps,
    input: (c) =>
        z.object({
            ...commonInput(c),
            directoryApi: idpAPIConfigSchemas.google
                .optional()
                .describe(
                    "Google Admin SDK access for group lookup and directory sync: the service account's JSON key (as an object), the admin to impersonate, and optionally the customer ID."
                ),
            directorySyncEnabled: c
                .field(GLOBAL_CREATE, "directorySyncEnabled")
                .describe(
                    `Create, update and remove users from the Google directory in the background (needs directoryApi). Docs: ${DOCS.directorySync}`
                )
        }),
    run: async (input, ctx) =>
        createIdp(ctx, input as CommonInput, {
            variant: "google",
            apiIntegrationEnabled: input.directoryApi ? true : undefined,
            apiConfig: input.directoryApi,
            directorySyncEnabled: input.directorySyncEnabled
        })
});

const createAzureIdp = defineTool({
    name: "create_azure_idp",
    title: "Add Microsoft Entra ID (Azure AD) sign-in",
    description: `Let users sign in with Microsoft Entra ID (Azure AD). Register an app in Entra (Web platform), create a client secret, and pass the tenant ID, client ID and secret; the endpoints and the permanent user ID (oid) are set for you. apiIntegrationEnabled uses the same app (with Microsoft Graph User.Read.All and GroupMember.Read.All application permissions) for group-based roles and directory sync. Returns the redirect URL to add to the app registration. ${SCOPE_TEXT} ${SIGN_OUT_TEXT} The Azure type needs Cloud or Enterprise. Docs: ${DOCS.azure}`,
    kind: "write",
    ...createOps,
    input: (c) =>
        z.object({
            ...commonInput(c),
            tenantId: z
                .string()
                .min(1)
                .describe(
                    "Directory (tenant) ID of the Entra tenant, from the app registration's overview."
                ),
            apiIntegrationEnabled: c.field(
                GLOBAL_CREATE,
                "apiIntegrationEnabled"
            ),
            directorySyncEnabled: c
                .field(GLOBAL_CREATE, "directorySyncEnabled")
                .describe(
                    `Create, update and remove users from Entra in the background (needs apiIntegrationEnabled). Docs: ${DOCS.directorySync}`
                )
        }),
    run: async (input, ctx) =>
        createIdp(ctx, input as CommonInput, {
            variant: "azure",
            ...azureUrls(input.tenantId.trim()),
            apiIntegrationEnabled: input.apiIntegrationEnabled,
            directorySyncEnabled: input.directorySyncEnabled
        })
});

const createOktaIdp = defineTool({
    name: "create_okta_idp",
    title: "Add Okta sign-in",
    description: `Let users sign in with Okta. Create an OIDC Web Application in Okta, and pass your Okta domain (e.g. "acme.okta.com"), the client ID and secret; leave authServerId empty for the org authorization server or give a custom one ("default"). directoryApi connects an Okta API service app (private key JWT) for group lookup and directory sync. Returns the redirect URL to add as a sign-in redirect URI. ${SCOPE_TEXT} ${SIGN_OUT_TEXT} Docs: ${DOCS.okta}`,
    kind: "write",
    ...createOps,
    input: (c) =>
        z.object({
            ...commonInput(c),
            oktaDomain: z
                .string()
                .min(1)
                .describe(
                    'Your Okta domain without https://, e.g. "acme.okta.com".'
                ),
            authServerId: z
                .string()
                .optional()
                .describe(
                    'Custom authorization server ID, e.g. "default". Omit for the org authorization server.'
                ),
            directoryApi: idpAPIConfigSchemas.okta
                .optional()
                .describe(
                    "Okta API service app for group lookup and directory sync: its client ID, PEM private key and key ID."
                ),
            directorySyncEnabled: c
                .field(GLOBAL_CREATE, "directorySyncEnabled")
                .describe(
                    `Create, update and remove users from the Okta directory in the background (needs directoryApi). Docs: ${DOCS.directorySync}`
                )
        }),
    run: async (input, ctx) =>
        createIdp(ctx, input as CommonInput, {
            variant: "okta",
            ...oktaUrls(
                input.oktaDomain
                    .replace(/^https?:\/\//, "")
                    .replace(/\/+$/, ""),
                input.authServerId
            ),
            apiIntegrationEnabled: input.directoryApi ? true : undefined,
            apiConfig: input.directoryApi,
            directorySyncEnabled: input.directorySyncEnabled
        })
});

const createJumpcloudIdp = defineTool({
    name: "create_jumpcloud_idp",
    title: "Add JumpCloud sign-in",
    description: `Let users sign in with JumpCloud. In the JumpCloud Admin Portal, create a Custom OIDC SSO application (Client Authentication Type "Client Secret Basic", Subject Claim "JumpCloud User ID", the Email and Profile standard scopes checked), then pass its client ID and secret and the region of your JumpCloud organization (us, eu or in). The endpoints, scopes and the permanent user ID (sub) are set for you, and the JumpCloud logout endpoint is used when sign-out of the identity provider is on. directoryApi connects a JumpCloud service account (Settings > Service Accounts, Read Only role) for group lookup and directory sync; it's separate from the SSO application. Returns the redirect URL to add under the application's Redirect URIs. ${SCOPE_TEXT} ${SIGN_OUT_TEXT} Docs: ${DOCS.jumpcloud}`,
    kind: "write",
    ...createOps,
    input: (c) =>
        z.object({
            ...commonInput(c),
            region: z
                .enum(JUMPCLOUD_REGIONS)
                .optional()
                .describe(
                    'The JumpCloud data center your organization is in: "us" (default), "eu" or "in". It sets the OAuth endpoints.'
                ),
            directoryApi: idpAPIConfigSchemas.jumpcloud
                .optional()
                .describe(
                    "JumpCloud service account for group lookup and directory sync: its client ID (starts with sa_) and client secret, not the SSO application's. orgId only for a service account in a multi-tenant portal."
                ),
            directorySyncEnabled: c
                .field(GLOBAL_CREATE, "directorySyncEnabled")
                .describe(
                    `Create, update and remove users from the JumpCloud directory in the background (needs directoryApi). Docs: ${DOCS.directorySync}`
                )
        }),
    run: async (input, ctx) => {
        const { authUrl, tokenUrl } = jumpcloudUrls(input.region ?? "us");
        return createIdp(ctx, input as CommonInput, {
            variant: "jumpcloud",
            authUrl,
            tokenUrl,
            apiIntegrationEnabled: input.directoryApi ? true : undefined,
            apiConfig: input.directoryApi,
            directorySyncEnabled: input.directorySyncEnabled
        });
    }
});

const createOidcIdp = defineTool({
    name: "create_oidc_idp",
    title: "Add a generic OpenID Connect provider",
    description: `Let users sign in with any OpenID Connect provider (Authentik, Keycloak, Zitadel, Pocket ID...). Pass the provider's authorization and token endpoints, client ID and secret. identifierPath picks the claim that identifies a user (default "sub"; use one that never changes, not email). For Google, Microsoft Entra ID, Okta or JumpCloud use their own tools instead. ${SCOPE_TEXT} ${SIGN_OUT_TEXT} Docs: ${DOCS.oidc}`,
    kind: "write",
    ...createOps,
    input: (c) =>
        z.object({
            ...commonInput(c),
            authUrl: c.field(GLOBAL_CREATE, "authUrl"),
            tokenUrl: c.field(GLOBAL_CREATE, "tokenUrl"),
            identifierPath: c.field(GLOBAL_CREATE, "identifierPath"),
            emailPath: c.field(GLOBAL_CREATE, "emailPath"),
            namePath: c.field(GLOBAL_CREATE, "namePath"),
            scopes: c
                .field(GLOBAL_CREATE, "scopes")
                .describe(
                    'Space-separated scopes (default "openid profile email").'
                )
        }),
    run: async (input, ctx) =>
        createIdp(
            ctx,
            input as CommonInput,
            compact({
                variant: "oidc",
                authUrl: input.authUrl,
                tokenUrl: input.tokenUrl,
                identifierPath: input.identifierPath,
                emailPath: input.emailPath,
                namePath: input.namePath,
                scopes: input.scopes
            })
        )
});

/** where each provider takes the post-logout redirect URI (docs: sign-out) */
const POST_LOGOUT_STEPS: Record<OidcIdpVariant, string> = {
    okta: "In Okta, add it to the app integration's Sign-out redirect URIs (General tab).",
    azure: "In Entra ID, add it to the app registration under Authentication, next to the existing redirect URI.",
    jumpcloud:
        "JumpCloud has no separate sign-out redirect setting. If it doesn't send users back to Pangolin, add it to the application's Redirect URIs (SSO tab).",
    oidc: "Register it at the provider as a post-logout redirect URI (Keycloak: Valid post logout redirect URIs; Authentik: Redirect URIs/Origins).",
    google: "Google doesn't support it."
};

/** runs a call against the org route when the server has org IdPs, else the global one */
async function orgOrGlobal<T>(
    ctx: ToolContext,
    orgId: string | undefined,
    org: () => Promise<T>,
    global: () => Promise<T>
): Promise<T> {
    if (orgId && ctx.catalog.has(ORG_LIST)) {
        try {
            return await org();
        } catch (e) {
            if (!isGlobalModeError(e)) throw e;
        }
    }
    return global();
}

const idpRef = {
    idpId: z.number().int().positive(),
    orgId: z
        .string()
        .optional()
        .describe("The organization, for organization IdPs.")
};

const listIdps = defineTool({
    name: "list_identity_providers",
    title: "List identity providers",
    description: `List identity providers: the organization's own (pass orgId; Cloud and Enterprise in org mode) or the server's global ones (root API key or server admin access). Shows each IdP's type (google, azure, okta, jumpcloud, oidc). Docs: ${DOCS.overview}`,
    kind: "read",
    operations: [GLOBAL_LIST],
    optionalOperations: [ORG_LIST],
    input: () => z.object({ orgId: z.string().optional() }),
    run: async ({ orgId }, ctx) => {
        const result: Record<string, unknown> = {};
        if (orgId && ctx.catalog.has(ORG_LIST)) {
            result.organization = await ctx.api
                .call(ORG_LIST, { params: { orgId }, query: { limit: 1000 } })
                .catch((e: Error) => `unavailable: ${e.message}`);
        }
        if (hasServerAccess(ctx.key)) {
            result.global = await ctx.api
                .call(GLOBAL_LIST, { query: { limit: 1000 } })
                .catch((e: Error) => `unavailable: ${e.message}`);
        }
        return result;
    }
});

const getIdp = defineTool({
    name: "get_identity_provider",
    title: "Get identity provider",
    description:
        "Get an identity provider's settings: type, OAuth endpoints, identifier and claim paths, provisioning, mappings, API integration and directory sync (secrets are not returned).",
    kind: "read",
    operations: [GLOBAL_GET],
    optionalOperations: [ORG_GET],
    input: () => z.object(idpRef),
    run: ({ idpId, orgId }, ctx) =>
        orgOrGlobal(
            ctx,
            orgId,
            () => ctx.api.call(ORG_GET, { params: { orgId: orgId!, idpId } }),
            () => ctx.api.call(GLOBAL_GET, { params: { idpId } })
        )
});

const updateIdp = defineTool({
    name: "update_identity_provider",
    title: "Update identity provider",
    description: `Change an identity provider: OAuth client ID/secret and endpoints, claim paths, scopes, provisioning (autoProvision, allowManualProvisioning), mappings (roleMapping, orgMapping, and sync* for directory sync), API integration (apiConfig) and directory sync. Only the fields in "changes" are updated; omitted secrets are kept. For global IdPs, an organization's mappings live on its policy: use set_idp_org_policy. Docs: ${DOCS.autoProvisioning}`,
    kind: "write",
    idempotent: true,
    operations: [GLOBAL_UPDATE],
    optionalOperations: [ORG_UPDATE],
    input: () =>
        z.object({
            ...idpRef,
            changes: z
                .record(z.string(), z.unknown())
                .describe(
                    "Fields to change, as in the create tools: clientId, clientSecret, authUrl, tokenUrl, identifierPath, emailPath, namePath, scopes, autoProvision, allowManualProvisioning, roleMapping, orgMapping, createMissingRoles, apiIntegrationEnabled, apiConfig, directorySyncEnabled, directorySyncDeletions, sessionRevalidation, rpLogoutEnabled, endSessionUrl, name. For signing out of the IdP (rpLogoutEnabled, endSessionUrl), prefer set_idp_sign_out. Use describe_api_operation on the update route for the full list."
                )
        }),
    run: ({ idpId, orgId, changes }, ctx) =>
        orgOrGlobal(
            ctx,
            orgId,
            () =>
                ctx.api.call(ORG_UPDATE, {
                    params: { orgId: orgId!, idpId },
                    body: changes
                }),
            () =>
                ctx.api.call(GLOBAL_UPDATE, {
                    params: { idpId },
                    body: changes
                })
        )
});

const setIdpSignOut = defineTool({
    name: "set_idp_sign_out",
    title: "Set sign-out of the identity provider",
    description: `Turn signing out of the identity provider on or off. When on, logging out of Pangolin (Log Out in the user menu) also ends the user's session at the IdP (OpenID Connect RP-initiated logout), so the next sign-in asks for their credentials again. Azure (Entra ID), Okta and JumpCloud find their end session URL themselves; a generic OIDC provider needs endSessionUrl (its end_session_endpoint, from its /.well-known/openid-configuration). Google doesn't support it. The user must register the returned postLogoutRedirectUri at the provider, or the IdP shows its own "signed out" page instead of returning to Pangolin. Docs: ${DOCS.signOut}`,
    kind: "write",
    idempotent: true,
    operations: [GLOBAL_GET, GLOBAL_UPDATE],
    optionalOperations: [ORG_GET, ORG_UPDATE],
    input: () =>
        z.object({
            ...idpRef,
            enabled: z
                .boolean()
                .describe("Sign users out of the IdP when they log out."),
            endSessionUrl: z
                .union([z.url(), z.literal("")])
                .optional()
                .describe(
                    `The IdP's end session URL. Needed for generic OIDC providers; leave out for Azure, Okta and JumpCloud. "" clears a URL set before.`
                )
        }),
    run: async ({ idpId, orgId, enabled, endSessionUrl }, ctx) => {
        const idp: any = await orgOrGlobal(
            ctx,
            orgId,
            () =>
                ctx.api.call(ORG_GET, {
                    params: { orgId: orgId!, idpId }
                }),
            () => ctx.api.call(GLOBAL_GET, { params: { idpId } })
        );
        const oidc = idp?.idpOidcConfig ?? {};
        const variant = (oidc.variant ?? "oidc") as OidcIdpVariant;
        if (enabled && variant === "google") {
            throw new Error(
                "Google doesn't support signing out of the identity provider: Google accounts stay signed in when users log out of Pangolin."
            );
        }
        const urlToUse =
            endSessionUrl === ""
                ? null
                : resolveEndSessionUrl({
                      variant,
                      authUrl: oidc.authUrl ?? "",
                      endSessionUrl: endSessionUrl ?? oidc.endSessionUrl ?? null
                  });
        if (enabled && !urlToUse) {
            throw new Error(
                variant === "oidc"
                    ? "This provider needs its end session URL: pass endSessionUrl (the end_session_endpoint in its /.well-known/openid-configuration). Ask the user if you can't find it."
                    : "Couldn't work out this provider's end session URL from its sign-in URL; pass endSessionUrl."
            );
        }
        const body = compact({ rpLogoutEnabled: enabled, endSessionUrl });
        await orgOrGlobal(
            ctx,
            orgId,
            () =>
                ctx.api.call(ORG_UPDATE, {
                    params: { orgId: orgId!, idpId },
                    body
                }),
            () => ctx.api.call(GLOBAL_UPDATE, { params: { idpId }, body })
        );
        if (!enabled) {
            return {
                signOut: "off",
                note: "Logging out of Pangolin no longer ends the IdP session."
            };
        }
        return {
            signOut: "on",
            endSessionUrl: urlToUse,
            postLogoutRedirectUri: postLogoutRedirectUri(ctx.dashboardUrl),
            registerIt: POST_LOGOUT_STEPS[variant],
            note: "Users who were already signed in also sign out of the IdP, but some IdPs ask them to confirm until they sign in again.",
            docs: DOCS.signOut
        };
    }
});

const deleteIdp = defineTool({
    name: "delete_identity_provider",
    title: "Delete identity provider",
    description:
        "Delete an identity provider. Its users can no longer sign in and lose their access. Confirm with the user first.",
    kind: "destructive",
    operations: [GLOBAL_DELETE],
    optionalOperations: [ORG_DELETE],
    input: () => z.object(idpRef),
    run: ({ idpId, orgId }, ctx) =>
        orgOrGlobal(
            ctx,
            orgId,
            () =>
                ctx.api.call(ORG_DELETE, { params: { orgId: orgId!, idpId } }),
            () => ctx.api.call(GLOBAL_DELETE, { params: { idpId } })
        )
});

const syncIdp = defineTool({
    name: "sync_identity_provider",
    title: "Run directory sync",
    description: `Run an identity provider's directory sync now instead of waiting for the next run. With dryRun=true (recommended first) it only reports which users would be created, updated or removed. Needs the API integration (Google, Entra ID, Okta, JumpCloud). Docs: ${DOCS.directorySync}`,
    kind: "write",
    operations: [GLOBAL_SYNC],
    optionalOperations: [ORG_SYNC],
    input: () =>
        z.object({
            ...idpRef,
            dryRun: z.boolean().optional()
        }),
    run: ({ idpId, orgId, dryRun }, ctx) =>
        orgOrGlobal(
            ctx,
            orgId,
            () =>
                ctx.api.call(ORG_SYNC, {
                    params: { orgId: orgId!, idpId },
                    body: compact({ dryRun })
                }),
            () =>
                ctx.api.call(GLOBAL_SYNC, {
                    params: { idpId },
                    body: compact({ dryRun, orgId })
                })
        )
});

const testIdpApi = defineTool({
    name: "test_idp_api_integration",
    title: "Test IdP API integration",
    description:
        "Check that an identity provider's API integration credentials work (reads a user and groups from the directory).",
    kind: "read",
    operations: [GLOBAL_TEST_API],
    optionalOperations: [ORG_TEST_API],
    input: () => z.object(idpRef),
    run: ({ idpId, orgId }, ctx) =>
        orgOrGlobal(
            ctx,
            orgId,
            () =>
                ctx.api.call(ORG_TEST_API, {
                    params: { orgId: orgId!, idpId },
                    body: {}
                }),
            () =>
                ctx.api.call(GLOBAL_TEST_API, {
                    params: { idpId },
                    body: {}
                })
        )
});

const createTestLink = defineTool({
    name: "create_idp_test_link",
    title: "Create IdP test sign-in link",
    description: `Create a one-time link to test an OIDC identity provider with a real account. Send the URL to the person; when they sign in through it, Pangolin records the claims it received and the organization and roles that person would get, without signing them in or changing anything. Read the outcome with get_idp_test_result. Use it after creating an IdP or changing its mappings. Docs: ${DOCS.testing}`,
    kind: "write",
    operations: [GLOBAL_TEST_LINK],
    optionalOperations: [ORG_TEST_LINK],
    input: () =>
        z.object({
            ...idpRef,
            label: z
                .string()
                .max(100)
                .optional()
                .describe("Who the link is for, e.g. their email.")
        }),
    run: ({ idpId, orgId, label }, ctx) =>
        orgOrGlobal(
            ctx,
            orgId,
            () =>
                ctx.api.call(ORG_TEST_LINK, {
                    params: { orgId: orgId!, idpId },
                    body: compact({ label })
                }),
            () =>
                ctx.api.call(GLOBAL_TEST_LINK, {
                    params: { idpId },
                    body: compact({ label })
                })
        )
});

const getTestResult = defineTool({
    name: "get_idp_test_result",
    title: "Get IdP test sign-in result",
    description:
        "Get the result of a test sign-in: the claims the identity provider sent, the identifier, email and name read from them, and the organization and roles the mappings gave. Pass linkId for one link (status pending until it's used), or leave it out for the latest completed test.",
    kind: "read",
    operations: [GLOBAL_TEST_LINK_GET, GLOBAL_TEST_LATEST],
    optionalOperations: [ORG_TEST_LINK_GET, ORG_TEST_LATEST],
    input: () =>
        z.object({
            ...idpRef,
            linkId: z.string().optional().describe("From create_idp_test_link.")
        }),
    run: ({ idpId, orgId, linkId }, ctx) =>
        orgOrGlobal(
            ctx,
            orgId,
            () =>
                linkId
                    ? ctx.api.call(ORG_TEST_LINK_GET, {
                          params: { orgId: orgId!, idpId, linkId }
                      })
                    : ctx.api.call(ORG_TEST_LATEST, {
                          params: { orgId: orgId!, idpId }
                      }),
            () =>
                linkId
                    ? ctx.api.call(GLOBAL_TEST_LINK_GET, {
                          params: { idpId, linkId }
                      })
                    : ctx.api.call(GLOBAL_TEST_LATEST, { params: { idpId } })
        )
});

const lookupDirectoryUser = defineTool({
    name: "lookup_idp_directory_user",
    title: "Look up user in IdP directory",
    description:
        "Find a person in an organization identity provider's directory by email, through its API integration (Google, Entra ID, Okta, JumpCloud). Returns their permanent user ID, which create_idp_user needs to add them before their first sign-in. Reads only.",
    kind: "read",
    operations: [ORG_DIRECTORY_USER],
    input: () =>
        z.object({
            orgId: z.string(),
            idpId: z.number().int().positive(),
            email: z.email()
        }),
    run: ({ orgId, idpId, email }, ctx) =>
        ctx.api.call(ORG_DIRECTORY_USER, {
            params: { orgId, idpId },
            query: { email }
        })
});

const POLICY_FIELDS = {
    roleMapping:
        "JMESPath expression run on the sign-in claims that returns the role name(s) in this organization, e.g. \"contains(groups, 'admins') && 'Admin' || 'Member'\".",
    orgMapping:
        "JMESPath expression that decides whether the user belongs to this organization (true/false or the orgId).",
    createMissingRoles:
        "Create roles the mapping returns that don't exist yet.",
    syncRoleMapping:
        "Role mapping used by directory sync (null: same as roleMapping).",
    syncOrgMapping:
        "Org mapping used by directory sync (null: same as orgMapping).",
    syncCreateMissingRoles: "Directory sync: create missing roles.",
    mappingsLinked: "Directory sync uses the sign-in mappings."
};

const setIdpOrgPolicy = defineTool({
    name: "set_idp_org_policy",
    title: "Set global IdP mappings for an org",
    description: `For a global identity provider (self-hosted; a root API key, or a server admin signed in with server admin access): set how its users map into one organization: which organization they join and which roles they get. Creates the policy if the organization has none, otherwise updates the given fields. Test the result with create_idp_test_link. Docs: ${DOCS.jmespath}`,
    kind: "write",
    idempotent: true,
    operations: [GLOBAL_POLICY_LIST, GLOBAL_POLICY, GLOBAL_POLICY_UPDATE],
    input: (c) => {
        const shape: Record<string, z.ZodType> = {
            idpId: z.number().int().positive(),
            orgId: z.string()
        };
        for (const [name, text] of Object.entries(POLICY_FIELDS)) {
            shape[name] = c
                .field(GLOBAL_POLICY_UPDATE, name)
                .optional()
                .describe(text);
        }
        return z.object(shape);
    },
    run: async (input, ctx) => {
        const { idpId, orgId, ...fields } = input as Record<string, any>;
        const params = { idpId, orgId };
        const existing: any = await ctx.api.call(GLOBAL_POLICY_LIST, {
            params: { idpId },
            query: { limit: 1000 }
        });
        const policies: any[] = existing?.policies ?? existing ?? [];
        const has = policies.some((p) => p.orgId === orgId);
        return ctx.api.call(has ? GLOBAL_POLICY_UPDATE : GLOBAL_POLICY, {
            params,
            body: compact(fields)
        });
    }
});

const removeIdpOrgPolicy = operationTool({
    name: "remove_idp_org_policy",
    title: "Remove global IdP from an org",
    description:
        "Remove a global identity provider's policy for an organization (self-hosted; a root API key, or a server admin signed in with server admin access): its users no longer get into that organization through it. Confirm with the user first.",
    kind: "destructive",
    op: GLOBAL_POLICY_DELETE
});

const linkIdpToOrg = operationTool({
    name: "link_idp_to_org",
    title: "Share org IdP with another org",
    description:
        "Let another organization use an identity provider one organization already set up (Cloud and Enterprise org IdPs; a root API key, or a server admin signed in with server admin access who is admin of both organizations): pass the target orgId, the idpId and the sourceOrgId that has it. Its users can then sign in to both. Set the new organization's mappings afterwards.",
    kind: "write",
    op: ORG_IMPORT
});

const unlinkIdpFromOrg = operationTool({
    name: "unlink_idp_from_org",
    title: "Unlink shared IdP from an org",
    description:
        "Stop an organization using an identity provider shared with it, keeping it in the other organizations (a root API key, or a server admin signed in with server admin access who is admin of the organization). Removes the organization's users who sign in with it. Confirm with the user first.",
    kind: "destructive",
    op: ORG_UNLINK
});

export const identityProviderTools: AnyTool[] = [
    createTestLink,
    getTestResult,
    lookupDirectoryUser,
    setIdpOrgPolicy,
    removeIdpOrgPolicy,
    linkIdpToOrg,
    unlinkIdpFromOrg,
    listIdps,
    getIdp,
    createGoogleIdp,
    createAzureIdp,
    createOktaIdp,
    createJumpcloudIdp,
    createOidcIdp,
    updateIdp,
    setIdpSignOut,
    deleteIdp,
    syncIdp,
    testIdpApi
];
