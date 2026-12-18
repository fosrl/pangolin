import { z } from "zod";
import { build } from "@server/build";
import { APP_VERSION } from "@server/lib/consts";
import { defineTool, dashboardLink, orgIdInput, type AnyTool } from "../tool";
import { operationTool } from "./factory";

const getContext = defineTool({
    name: "get_context",
    title: "Get connection context",
    description:
        "Start here. Returns what this connection can do: the Pangolin edition and version, whether the API key is a root (server-wide) key or scoped to organizations, the organizations it can reach, the actions it is allowed, whether the connection is read-only, and the dashboard URL. Call it before anything else in a session, and again when a call fails with a permission error.",
    kind: "read",
    operations: [],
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
            build
        },
        dashboardUrl: ctx.dashboardUrl,
        apiKey: {
            id: ctx.key.apiKeyId,
            name: ctx.key.name,
            scope: ctx.key.isRoot
                ? "root (every organization)"
                : "organization",
            orgIds: ctx.key.isRoot ? "all (use list_orgs)" : ctx.key.orgIds,
            allowedActions: ctx.key.actions
        },
        readOnly: ctx.readOnly,
        notes: [
            ctx.readOnly
                ? "This connection is read-only: only tools that read are offered."
                : "Tools marked destructive delete or replace data; confirm with the user first.",
            "Some features need the Enterprise Edition or a paid Cloud plan; the API returns 403 when they are missing."
        ]
    })
});

const listOrgs = defineTool({
    name: "list_orgs",
    title: "List organizations",
    description:
        "List the organizations this API key can reach. An organization holds sites, resources, clients, users, roles and settings; almost every other tool needs its orgId. Org-scoped keys see only their own organizations.",
    kind: "read",
    operations: ["GET /org/{orgId}"],
    optionalOperations: ["GET /orgs"],
    input: () => z.object({}),
    run: async (_input, ctx) => {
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
        "Get an organization's settings: name, subnets, security settings (2FA, session length, password expiry) and log retention.",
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
        "Change an organization's name, security settings (require two-factor auth, max session length, password expiry) and log retention (days kept for request, access, action, connection, AI session, SSH and DNS logs). Only the fields you pass change.",
    kind: "write",
    idempotent: true,
    op: "POST /org/{orgId}"
});

export const orgTools: AnyTool[] = [
    getContext,
    listOrgs,
    getOrg,
    getOrgOverview,
    updateOrgSettings
];
