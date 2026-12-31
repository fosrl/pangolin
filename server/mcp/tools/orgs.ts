import { z } from "zod";
import { build } from "@server/build";
import { APP_VERSION } from "@server/lib/consts";
import {
    defineTool,
    dashboardLink,
    hasServerAccess,
    orgIdInput,
    type AnyTool,
    type ToolContext
} from "../tool";
import { ApiError } from "../apiCaller";
import { operationTool } from "./factory";

async function enterpriseLicense(ctx: ToolContext) {
    if (!ctx.catalog.has("GET /server-info")) return undefined;
    const info: any = await ctx.api
        .call("GET /server-info", {})
        .catch(() => undefined);
    if (!info) return undefined;
    return {
        licenseActive: info.enterpriseLicenseValid
    };
}

const getContext = defineTool({
    name: "get_context",
    title: "Get connection context",
    description:
        "Start here. Returns what this connection can do: the Pangolin edition and version, whether the API key is a root (server-wide) key or scoped to organizations, the organizations it can reach, the actions it is allowed, whether the connection is read-only, and the dashboard URL. Call it before anything else in a session, and again when a call fails with a permission error.",
    kind: "read",
    operations: [],
    optionalOperations: ["GET /server-info"],
    input: () => z.object({}),
    run: async (_input, ctx) => ({
        pangolin: {
            version: APP_VERSION,
            edition:
                build === "oss"
                    ? "Community Edition (open source)"
                    : build === "enterprise"
                      ? "Enterprise Edition"
                      : "Pangolin Cloud",
            build,
            ...(build === "enterprise"
                ? await enterpriseLicense(ctx)
                : undefined)
        },
        dashboardUrl: ctx.dashboardUrl,
        ...(ctx.key.user
            ? {
                  signedInUser: {
                      user: ctx.key.user.label,
                      client: ctx.key.user.clientName,
                      scope: "organization admin in each of orgIds",
                      orgIds: ctx.key.orgIds,
                      allowedActions:
                          "what your roles (and actions given to you directly) allow in each organization, as in the dashboard; can also create organizations (create_org)",
                      serverAdmin: ctx.key.serverAdmin
                          ? "yes: root-only operations work too (global identity providers, every user and organization on the server), but changing what's inside an organization still needs org admin there"
                          : "no: root-only operations aren't available (a server admin can connect again and tick Server admin access)"
                  }
              }
            : {
                  apiKey: {
                      id: ctx.key.apiKeyId,
                      name: ctx.key.name,
                      scope: ctx.key.isRoot
                          ? "root (every organization)"
                          : "organization",
                      orgIds: ctx.key.isRoot
                          ? "all (use list_orgs)"
                          : ctx.key.orgIds,
                      allowedActions: ctx.key.actions
                  }
              }),
        readOnly: ctx.readOnly,
        ...(ctx.unavailableTools?.length
            ? {
                  unavailableOnThisEdition: {
                      tools: ctx.unavailableTools,
                      why:
                          build === "oss"
                              ? "Paid features: they need Pangolin Enterprise Edition or Pangolin Cloud. This server runs the Community Edition."
                              : "This server's edition doesn't serve these features."
                  }
              }
            : {}),
        notes: [
            ctx.readOnly
                ? "This connection is read-only: only tools that read are offered."
                : "Tools marked destructive delete or replace data; confirm with the user first.",
            "Some features need the Enterprise Edition (with an active license) or a paid Cloud plan; the API returns 403 when they are missing."
        ]
    })
});

const listOrgs = defineTool({
    name: "list_orgs",
    title: "List organizations",
    description:
        "List the organizations this connection can reach (an API key's orgs, or the orgs where the signed-in user is admin). An organization holds sites, resources, clients, users, roles and settings; almost every other tool needs its orgId. Org-scoped keys see only their own organizations. A server admin signed in with server admin access also sees the server's other organizations, marked manageable: false: they can be deleted or given IdP policies, but not changed inside.",
    kind: "read",
    operations: ["GET /org/{orgId}"],
    optionalOperations: ["GET /orgs"],
    input: () => z.object({}),
    run: async (_input, ctx) => {
        if (
            ctx.key.user &&
            hasServerAccess(ctx.key) &&
            ctx.catalog.has("GET /orgs")
        ) {
            // a server admin: every org, marked by whether they're admin of it
            const data = await ctx.api.call("GET /orgs", {
                query: { limit: 1000 }
            });
            const manageable = new Set(ctx.key.orgIds);
            return {
                orgs: (data.orgs ?? []).map((o: any) => ({
                    orgId: o.orgId,
                    name: o.name,
                    manageable: manageable.has(o.orgId),
                    dashboard: dashboardLink(ctx, `/${o.orgId}/settings`)
                })),
                pagination: data.pagination,
                note: "manageable: false means the user is server admin but not admin of that organization: its sites, resources, users and settings can't be read or changed."
            };
        }
        if (ctx.key.isRoot && ctx.catalog.has("GET /orgs")) {
            const data = await ctx.api.call("GET /orgs", {
                query: { limit: 1000 }
            });
            return {
                orgs: (data.orgs ?? []).map((o: any) => ({
                    orgId: o.orgId,
                    name: o.name,
                    dashboard: dashboardLink(ctx, `/${o.orgId}/settings`)
                })),
                pagination: data.pagination
            };
        }
        const orgs = await Promise.all(
            ctx.key.orgIds.map(async (orgId) => {
                try {
                    const data = await ctx.api.call("GET /org/{orgId}", {
                        params: { orgId }
                    });
                    return {
                        orgId,
                        name: data.org?.name ?? data.name,
                        dashboard: dashboardLink(ctx, `/${orgId}/settings`)
                    };
                } catch {
                    return { orgId };
                }
            })
        );
        return { orgs };
    }
});

const getOrg = operationTool({
    name: "get_org",
    title: "Get organization",
    description:
        "Get an organization's settings: name, subnets, security settings (2FA, session length, password expiry, whether device posture is required) and log retention. For the posture requirements themselves use get_device_posture_policy.",
    kind: "read",
    op: "GET /org/{orgId}"
});

const getOrgOverview = defineTool({
    name: "get_org_overview",
    title: "Get organization overview",
    description:
        "A health summary of an organization in one call: how many sites, public resources, private resources, clients and users it has, which sites are offline, and which public resources are unhealthy or degraded. Good first step for 'how is my setup doing' or troubleshooting.",
    kind: "read",
    operations: [
        "GET /org/{orgId}/sites",
        "GET /org/{orgId}/public-resources",
        "GET /org/{orgId}/private-resources",
        "GET /org/{orgId}/clients",
        "GET /org/{orgId}/users"
    ],
    input: () => z.object({ orgId: orgIdInput }),
    run: async ({ orgId }, ctx) => {
        const params = { orgId };
        const settle = async <T>(p: Promise<T>) => {
            try {
                return { ok: true as const, value: await p };
            } catch (e) {
                return { ok: false as const, error: (e as Error).message };
            }
        };
        const [
            sites,
            offlineSites,
            resources,
            unhealthy,
            degraded,
            privateResources,
            clients,
            users
        ] = await Promise.all([
            settle(
                ctx.api.call("GET /org/{orgId}/sites", {
                    params,
                    query: { pageSize: 1 }
                })
            ),
            settle(
                ctx.api.call("GET /org/{orgId}/sites", {
                    params,
                    query: { pageSize: 50, online: "false" }
                })
            ),
            settle(
                ctx.api.call("GET /org/{orgId}/public-resources", {
                    params,
                    query: { pageSize: 1 }
                })
            ),
            settle(
                ctx.api.call("GET /org/{orgId}/public-resources", {
                    params,
                    query: { pageSize: 50, healthStatus: "unhealthy" }
                })
            ),
            settle(
                ctx.api.call("GET /org/{orgId}/public-resources", {
                    params,
                    query: { pageSize: 50, healthStatus: "degraded" }
                })
            ),
            settle(
                ctx.api.call("GET /org/{orgId}/private-resources", {
                    params,
                    query: { pageSize: 1 }
                })
            ),
            settle(
                ctx.api.call("GET /org/{orgId}/clients", {
                    params,
                    query: { pageSize: 1 }
                })
            ),
            settle(
                ctx.api.call("GET /org/{orgId}/users", {
                    params,
                    query: { pageSize: 1 }
                })
            )
        ]);

        const total = (r: { ok: boolean; value?: any; error?: string }) =>
            r.ok ? (r.value?.pagination?.total ?? null) : `error: ${r.error}`;
        const items = (
            r: { ok: boolean; value?: any; error?: string },
            key: string,
            pickFn: (x: any) => unknown
        ) => (r.ok ? (r.value?.[key] ?? []).map(pickFn) : `error: ${r.error}`);

        return {
            orgId,
            counts: {
                sites: total(sites),
                publicResources: total(resources),
                privateResources: total(privateResources),
                clients: total(clients),
                users: total(users)
            },
            offlineSites: items(offlineSites, "sites", (s) => ({
                siteId: s.siteId,
                niceId: s.niceId,
                name: s.name,
                type: s.type
            })),
            unhealthyPublicResources: items(unhealthy, "resources", (r) => ({
                resourceId: r.resourceId,
                niceId: r.niceId,
                name: r.name
            })),
            degradedPublicResources: items(degraded, "resources", (r) => ({
                resourceId: r.resourceId,
                niceId: r.niceId,
                name: r.name
            })),
            dashboard: dashboardLink(ctx, `/${orgId}/settings`)
        };
    }
});

const updateOrgSettings = operationTool({
    name: "update_org_settings",
    title: "Update organization settings",
    description:
        "Change an organization's name, security settings (require two-factor auth, max session length, password expiry) and log retention (days kept for request, access, action, connection, AI session, AI governance, SSH and DNS logs), and whether admins are emailed about approval requests (approvalEmailsEnabled). Only the fields you pass change. For what user devices need to connect, use set_device_posture_policy.",
    kind: "write",
    idempotent: true,
    op: "POST /org/{orgId}"
});

const getDevicePosture = operationTool({
    name: "get_device_posture_policy",
    title: "Get device posture policy",
    description:
        "Get what the organization requires of user devices before they can connect (device posture): whether it is on, and per operating system (macOS, Windows, Linux, iOS, Android) the minimum version and required checks such as disk encryption and firewall. While it is on, operating systems without a profile can't connect. Machine clients are exempt. To list the devices that fail it use list_user_devices with posture failing, and get_client (postureChecks) for which checks one device fails.",
    kind: "read",
    op: "GET /org/{orgId}/device-posture"
});

const testDevicePosture = operationTool({
    name: "test_device_posture_policy",
    title: "Test device posture policy",
    description:
        "Count the organization's user devices a set of posture profiles would block, from what each device last reported, and list them with their owner and the checks each fails (20 unless you pass a higher limit). Changes nothing. Run it before set_device_posture_policy.",
    kind: "read",
    op: "POST /org/{orgId}/device-posture/test"
});

const setDevicePosture = operationTool({
    name: "set_device_posture_policy",
    title: "Set device posture policy",
    description:
        "Change what user devices need to connect to the organization. Only the fields you pass change, but profiles replaces the whole list, so include the operating systems to keep. Connected devices that don't meet the new policy are disconnected within about a minute, and operating systems without a profile are blocked: run test_device_posture_policy first and confirm the number of blocked devices with the user.",
    kind: "destructive",
    idempotent: true,
    op: "POST /org/{orgId}/device-posture"
});

const BRANDING = "https://docs.pangolin.net/manage/branding";

const getLoginBranding = operationTool({
    name: "get_login_page_branding",
    title: "Get login page branding",
    description: `Get how the organization's sign-in and resource authentication pages look: logo, colors, titles and custom CSS. Docs: ${BRANDING}`,
    kind: "read",
    op: "GET /org/{orgId}/login-page-branding"
});

const BRANDING_GET = "GET /org/{orgId}/login-page-branding" as const;
const BRANDING_PUT = "PUT /org/{orgId}/login-page-branding" as const;
const BRANDING_FIELDS = [
    "logoUrl",
    "logoWidth",
    "logoHeight",
    "primaryColor",
    "resourceTitle",
    "resourceSubtitle",
    "orgTitle",
    "orgSubtitle",
    "customCss",
    "enabled"
] as const;

const setLoginBranding = defineTool({
    name: "set_login_page_branding",
    title: "Set login page branding",
    description: `Brand the pages users sign in on: logo URL and size in pixels, primary color (hex), titles and subtitles for resource pages and the organization sign-in page, custom CSS (Enterprise), and enabled (false turns branding off without deleting it). Only the fields you pass change. The first time, resourceTitle is required. Organization titles apply only with organization identity providers or on Cloud. Docs: ${BRANDING}`,
    kind: "write",
    idempotent: true,
    operations: [BRANDING_GET, BRANDING_PUT],
    input: (c) => {
        const shape: Record<string, z.ZodType> = { orgId: orgIdInput };
        for (const name of BRANDING_FIELDS) {
            shape[name] = c.field(BRANDING_PUT, name).optional();
        }
        return z.object(shape);
    },
    run: async (input, ctx, raw) => {
        const orgId = input.orgId as string;
        const current: any = await ctx.api
            .call(BRANDING_GET, { params: { orgId } })
            .catch((e) => {
                if (e instanceof ApiError && e.status === 404) return null;
                throw e;
            });
        const body: Record<string, unknown> = {
            logoWidth: 100,
            logoHeight: 100
        };
        for (const name of BRANDING_FIELDS) {
            const value = raw[name] !== undefined ? raw[name] : current?.[name];
            if (value !== undefined && value !== null) body[name] = value;
        }
        if (body.resourceTitle === undefined) {
            throw new Error(
                "Pass resourceTitle: the organization has no branding yet"
            );
        }
        return ctx.api.call(BRANDING_PUT, { params: { orgId }, body });
    }
});

const deleteLoginBranding = operationTool({
    name: "delete_login_page_branding",
    title: "Delete login page branding",
    description:
        "Delete the organization's login page branding; its sign-in pages go back to the default look.",
    kind: "destructive",
    op: "DELETE /org/{orgId}/login-page-branding"
});

const createOrg = defineTool({
    name: "create_org",
    title: "Create organization",
    description:
        "Create a new organization. A signed-in user becomes its owner and admin, as when creating one in the dashboard; with a root API key, the server admin becomes the owner. The server can limit this to server admins (flags.disable_user_create_org), and on Pangolin Cloud the plan limits how many organizations you can have. Leave subnet, utilitySubnet and ipv6Prefix out to use the server's defaults. Docs: https://docs.pangolin.net/manage/organizations/understanding-organizations",
    kind: "write",
    operations: ["PUT /org"],
    optionalOperations: ["GET /pick-org-defaults"],
    input: (c) =>
        z.object({
            orgId: c
                .field("PUT /org", "orgId")
                .describe(
                    "The new organization's ID (its slug in dashboard URLs): lowercase letters, numbers, underscores and single hyphens, up to 32 characters."
                ),
            name: c.field("PUT /org", "name").describe("Display name."),
            subnet: c
                .field("PUT /org", "subnet")
                .optional()
                .describe(
                    "IPv4 CIDR for the organization's clients and private resources. Defaults to the server's."
                ),
            utilitySubnet: c
                .field("PUT /org", "utilitySubnet")
                .optional()
                .describe(
                    "IPv4 CIDR for internal addresses. Must not overlap subnet. Defaults to the server's."
                ),
            ipv6Prefix: c
                .field("PUT /org", "ipv6Prefix")
                .optional()
                .describe(
                    "IPv6 /96 that client and site tunnel IPv6 addresses are derived from. Defaults to the server's; pass an empty string to turn IPv6 over the tunnel off. It can't be changed later."
                )
        }),
    run: async ({ orgId, name }, ctx, raw) => {
        let { subnet, utilitySubnet, ipv6Prefix } = raw as {
            subnet?: string;
            utilitySubnet?: string;
            ipv6Prefix?: string | null;
        };
        if (
            (!subnet || !utilitySubnet) &&
            ctx.catalog.has("GET /pick-org-defaults")
        ) {
            const defaults = await ctx.api.call("GET /pick-org-defaults", {});
            subnet ??= defaults.subnet;
            utilitySubnet ??= defaults.utilitySubnet;
        }
        const org = await ctx.api.call("PUT /org", {
            body: {
                orgId,
                name,
                subnet,
                utilitySubnet,
                // left out, the server uses its default prefix
                ...(ipv6Prefix !== undefined ? { ipv6Prefix } : {})
            }
        });
        return {
            orgId: org.orgId ?? orgId,
            name: org.name ?? name,
            dashboard: dashboardLink(ctx, `/${orgId}/settings`),
            next: "Add a site (create_site) to connect a network, then publish resources. Invite users with invite_user."
        };
    }
});

export const orgTools: AnyTool[] = [
    getContext,
    listOrgs,
    createOrg,
    getOrg,
    getOrgOverview,
    updateOrgSettings,
    getDevicePosture,
    testDevicePosture,
    setDevicePosture,
    getLoginBranding,
    setLoginBranding,
    deleteLoginBranding
];
