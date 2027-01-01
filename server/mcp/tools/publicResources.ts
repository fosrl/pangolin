import { z } from "zod";
import { ApiError, ignoreConflict } from "../apiCaller";
import type { OperationCatalog, OperationKey } from "../operations";
import {
    compact,
    dashboardLink,
    defineTool,
    orgIdInput,
    type AnyTool,
    type ToolContext
} from "../tool";
import { operationTool } from "./factory";

const DOCS = {
    http: "https://docs.pangolin.net/manage/resources/public/http-https",
    raw: "https://docs.pangolin.net/manage/resources/public/raw-resources",
    auth: "https://docs.pangolin.net/manage/resources/public/authentication",
    targets: "https://docs.pangolin.net/manage/resources/public/targets",
    rules: "https://docs.pangolin.net/manage/access-control/rules",
    policies:
        "https://docs.pangolin.net/manage/resources/public/resource-policies",
    links: "https://docs.pangolin.net/manage/access-control/links",
    ssh: "https://docs.pangolin.net/manage/resources/public/ssh",
    rdp: "https://docs.pangolin.net/manage/resources/public/rdp",
    vnc: "https://docs.pangolin.net/manage/resources/public/vnc",
    sessions:
        "https://docs.pangolin.net/manage/resources/public/resource-sessions"
};

const CREATE: OperationKey = "PUT /org/{orgId}/public-resource";
const ADD_TARGET: OperationKey = "PUT /public-resource/{resourceId}/target";
const UPDATE: OperationKey = "POST /public-resource/{resourceId}";

export const resourceLink = (
    ctx: ToolContext,
    orgId: string,
    niceId?: string
) =>
    niceId
        ? dashboardLink(ctx, `/${orgId}/settings/resources/public/${niceId}`)
        : dashboardLink(ctx, `/${orgId}/settings/resources/public`);

/** fields of a target, taken from the create-target route */
function targetSchema(c: OperationCatalog, names: readonly string[]) {
    return z.object(c.fields(ADD_TARGET, names));
}

const HTTP_TARGET_FIELDS = [
    "siteId",
    "ip",
    "port",
    "method",
    "enabled",
    "path",
    "pathMatchType",
    "rewritePath",
    "rewritePathType",
    "priority",
    "hcEnabled",
    "hcPath",
    "hcScheme",
    "hcInterval",
    "hcTimeout",
    "hcStatus"
] as const;

/** access settings applied after a resource is created */
const accessInput = z
    .object({
        sso: z
            .boolean()
            .optional()
            .describe(
                "Require users to sign in with their Pangolin account (default true). Set false only for apps that must be public or use other auth."
            ),
        roleIds: z
            .array(z.number().int())
            .optional()
            .describe(
                "Roles allowed in, besides the Admin role (see list_roles)."
            ),
        userIds: z
            .array(z.string())
            .optional()
            .describe("Users allowed in individually (see list_users).")
    })
    .optional();

async function applyAccess(
    ctx: ToolContext,
    resourceId: number,
    access: z.output<typeof accessInput>
) {
    const done: string[] = [];
    if (!access) return done;
    if (access.sso === false) {
        await ctx.api.call(UPDATE, {
            params: { resourceId },
            body: { sso: false }
        });
        done.push("turned off sign-in (sso=false)");
    }
    for (const roleId of access.roleIds ?? []) {
        await ctx.api.call("POST /public-resource/{resourceId}/roles/add", {
            params: { resourceId },
            body: { roleId }
        });
        done.push(`allowed role ${roleId}`);
    }
    for (const userId of access.userIds ?? []) {
        await ctx.api.call("POST /public-resource/{resourceId}/users/add", {
            params: { resourceId },
            body: { userId }
        });
        done.push(`allowed user ${userId}`);
    }
    return done;
}

const ACCESS_OPS: OperationKey[] = [
    UPDATE,
    "POST /public-resource/{resourceId}/roles/add",
    "POST /public-resource/{resourceId}/users/add"
];

/**
 * Runs the follow-up steps after a resource is created. If one fails, the
 * resource stays and the agent is told what was and wasn't done, so it can
 * fix it up rather than leave a half-made resource unexplained.
 */
async function finishResource(
    ctx: ToolContext,
    orgId: string,
    resource: any,
    steps: () => Promise<Record<string, unknown>>
) {
    const base = {
        resource: {
            resourceId: resource.resourceId,
            niceId: resource.niceId,
            name: resource.name,
            fullDomain: resource.fullDomain ?? undefined,
            proxyPort: resource.proxyPort ?? undefined
        },
        dashboard: resourceLink(ctx, orgId, resource.niceId)
    };
    try {
        return { ...base, ...(await steps()) };
    } catch (e) {
        return {
            ...base,
            warning: `The resource was created, but a follow-up step failed: ${
                e instanceof ApiError ? `${e.op}: ${e.message}` : String(e)
            }. Fix it with the update tools, or delete the resource and retry.`
        };
    }
}

/** `string | null` -> `string`, for fields where null means "remove" */
function unwrapNullable(schema: z.ZodType): z.ZodType {
    const def = (schema as any)._zod?.def;
    if (def?.type === "nullable" || def?.type === "optional") {
        return unwrapNullable(def.innerType);
    }
    if (def?.type === "union") {
        const nonNull = def.options.filter(
            (o: any) => o._zod?.def?.type !== "null"
        );
        if (nonNull.length === 1) return nonNull[0];
    }
    return schema;
}

const listPublicResources = operationTool({
    name: "list_public_resources",
    title: "List public resources",
    description: `List the public resources in an organization: services published on a domain (HTTP/HTTPS apps, browser SSH/RDP/VNC, AI gateway) or on a port of the Pangolin server (raw TCP/UDP), reached through a site. Filter by name (query), protocol, site, health, whether auth is on (authState) and labels. Docs: ${DOCS.http}`,
    kind: "read",
    op: "GET /org/{orgId}/public-resources"
});

const getPublicResource = defineTool({
    name: "get_public_resource",
    title: "Get public resource",
    description:
        "Get a public resource with everything needed to understand it: its settings, targets (where traffic goes), who may access it (roles, users) and its policies. Pass the numeric resourceId (from list_public_resources), or orgId and the niceId from a dashboard URL.",
    kind: "read",
    operations: [
        "GET /public-resource/{resourceId}",
        "GET /org/{orgId}/public-resource/{niceId}",
        "GET /public-resource/{resourceId}/targets",
        "GET /public-resource/{resourceId}/roles",
        "GET /public-resource/{resourceId}/users"
    ],
    optionalOperations: ["GET /public-resource/{resourceId}/policies"],
    input: () =>
        z.object({
            resourceId: z.number().int().positive().optional(),
            orgId: orgIdInput.optional(),
            niceId: z
                .string()
                .optional()
                .describe("Readable resource ID; needs orgId too.")
        }),
    run: async (input, ctx) => {
        let resourceId: number | undefined = input.resourceId;
        if (!resourceId) {
            if (!input.orgId || !input.niceId) {
                throw new Error("Pass resourceId, or orgId and niceId");
            }
            const found: any = await ctx.api.call(
                "GET /org/{orgId}/public-resource/{niceId}",
                { params: { orgId: input.orgId, niceId: input.niceId } }
            );
            resourceId = found.resourceId as number;
        }
        const id: number = resourceId!;
        const params = { resourceId: id };
        const [resource, targets, roles, users] = await Promise.all([
            ctx.api.call("GET /public-resource/{resourceId}", { params }),
            ctx.api.call("GET /public-resource/{resourceId}/targets", {
                params,
                query: { limit: 1000 }
            }),
            ctx.api.call("GET /public-resource/{resourceId}/roles", { params }),
            ctx.api.call("GET /public-resource/{resourceId}/users", { params })
        ]);
        let policies: unknown;
        if (ctx.catalog.has("GET /public-resource/{resourceId}/policies")) {
            policies = await ctx.api
                .call("GET /public-resource/{resourceId}/policies", { params })
                .catch(() => undefined);
        }
        return {
            resource,
            targets: targets?.targets ?? targets,
            allowedRoles: roles?.roles ?? roles,
            allowedUsers: users?.users ?? users,
            policies,
            dashboard: resourceLink(ctx, resource.orgId, resource.niceId)
        };
    }
});

const createHttpResource = defineTool({
    name: "create_http_resource",
    title: "Publish a web app (HTTP resource)",
    description: `Publish a web app, API or dashboard on a domain, behind Pangolin's authentication. Creates the public resource, points it at one or more targets (a host:port reachable from a site), and sets who may access it. By default users must sign in and only the Admin role is allowed; add roles or users with access. Get domainId from list_domains and siteId from list_sites. Pick method "https" when the backend itself serves TLS. Several targets load-balance; path fields route parts of the site to different targets. Docs: ${DOCS.http}`,
    kind: "write",
    operations: [CREATE, ADD_TARGET, ...ACCESS_OPS],
    input: (c) =>
        z.object({
            orgId: orgIdInput,
            name: c.field(CREATE, "name"),
            domainId: c
                .field(CREATE, "domainId")
                .describe("Domain to publish on (see list_domains)."),
            subdomain: c
                .field(CREATE, "subdomain")
                .describe(
                    'Subdomain under the domain, e.g. "grafana" for grafana.example.com. Omit or null to use the domain itself. "*.apps" style wildcards need Cloud or Enterprise.'
                ),
            matchBaseDomain: c.field(CREATE, "matchBaseDomain"),
            targets: z
                .array(targetSchema(c, HTTP_TARGET_FIELDS))
                .min(1)
                .describe(
                    "Where to send traffic: siteId, the host or IP as seen from that site (ip), port, and method (http or https)."
                ),
            access: accessInput
        }),
    run: async (input, ctx) => {
        const resource = await ctx.api.call(CREATE, {
            params: { orgId: input.orgId },
            body: compact({
                name: input.name,
                http: true,
                protocol: "tcp",
                mode: "http",
                domainId: input.domainId,
                subdomain: input.subdomain,
                matchBaseDomain: input.matchBaseDomain
            })
        });
        return finishResource(ctx, input.orgId, resource, async () => {
            const targets = [];
            for (const t of input.targets) {
                targets.push(
                    await ctx.api.call(ADD_TARGET, {
                        params: { resourceId: resource.resourceId },
                        body: compact({ method: "http", ...t })
                    })
                );
            }
            const access = await applyAccess(
                ctx,
                resource.resourceId,
                input.access
            );
            return {
                url: resource.fullDomain
                    ? `https://${resource.fullDomain}`
                    : undefined,
                targets: targets.map((t: any) => ({
                    targetId: t.targetId,
                    siteId: t.siteId,
                    ip: t.ip,
                    port: t.port,
                    method: t.method
                })),
                access: access.length
                    ? access
                    : ["sign-in required; Admin role allowed"]
            };
        });
    }
});

const createBrowserAccessResource = defineTool({
    name: "create_browser_access_resource",
    title: "Publish SSH, RDP or VNC in the browser",
    description: `Publish a remote shell (ssh), Windows desktop (rdp) or remote display (vnc) on a domain, opened in the browser behind Pangolin's authentication. No client software needed. The target is the machine's host and port as seen from the site (22, 3389, 5900...). For SSH, pamMode/authDaemonMode choose how users are authenticated on the host (see docs). Docs: ${DOCS.ssh}, ${DOCS.rdp}, ${DOCS.vnc}`,
    kind: "write",
    operations: [CREATE, ADD_TARGET, ...ACCESS_OPS],
    input: (c) =>
        z.object({
            orgId: orgIdInput,
            mode: z.enum(["ssh", "rdp", "vnc"]),
            name: c.field(CREATE, "name"),
            domainId: c.field(CREATE, "domainId"),
            subdomain: c.field(CREATE, "subdomain"),
            target: targetSchema(c, ["siteId", "ip", "port"]),
            pamMode: c.field(CREATE, "pamMode"),
            authDaemonMode: c.field(CREATE, "authDaemonMode"),
            authDaemonPort: c.field(CREATE, "authDaemonPort"),
            access: accessInput
        }),
    run: async (input, ctx) => {
        const resource = await ctx.api.call(CREATE, {
            params: { orgId: input.orgId },
            body: compact({
                name: input.name,
                http: true,
                protocol: "tcp",
                mode: input.mode,
                domainId: input.domainId,
                subdomain: input.subdomain,
                ...(input.mode === "ssh"
                    ? {
                          pamMode: input.pamMode,
                          authDaemonMode: input.authDaemonMode,
                          authDaemonPort: input.authDaemonPort
                      }
                    : {})
            })
        });
        return finishResource(ctx, input.orgId, resource, async () => {
            const target = await ctx.api.call(ADD_TARGET, {
                params: { resourceId: resource.resourceId },
                body: { ...input.target, mode: input.mode }
            });
            const access = await applyAccess(
                ctx,
                resource.resourceId,
                input.access
            );
            return {
                url: resource.fullDomain
                    ? `https://${resource.fullDomain}`
                    : undefined,
                target: { targetId: target.targetId },
                access
            };
        });
    }
});

const createTcpUdpResource = defineTool({
    name: "create_tcp_udp_resource",
    title: "Publish a raw TCP/UDP service",
    description: `Publish a TCP or UDP service (game server, database, MQTT...) on a port of the Pangolin server. Raw resources have no authentication: anyone who can reach the port can connect, so prefer a private resource when only your users need it. Self-hosted servers must allow raw resources in their config and open the port. Docs: ${DOCS.raw}`,
    kind: "write",
    operations: [CREATE, ADD_TARGET],
    input: (c) =>
        z.object({
            orgId: orgIdInput,
            name: c.field(CREATE, "name"),
            protocol: z.enum(["tcp", "udp"]),
            proxyPort: z
                .number()
                .int()
                .min(1)
                .max(65535)
                .describe("Port on the Pangolin server to listen on."),
            targets: z
                .array(targetSchema(c, ["siteId", "ip", "port", "enabled"]))
                .min(1)
        }),
    run: async (input, ctx) => {
        const resource = await ctx.api.call(CREATE, {
            params: { orgId: input.orgId },
            body: {
                name: input.name,
                http: false,
                protocol: input.protocol,
                proxyPort: input.proxyPort
            }
        });
        return finishResource(ctx, input.orgId, resource, async () => {
            const targets = [];
            for (const t of input.targets) {
                targets.push(
                    await ctx.api.call(ADD_TARGET, {
                        params: { resourceId: resource.resourceId },
                        body: { ...t, mode: input.protocol }
                    })
                );
            }
            return {
                listensOn: `${input.protocol}/${input.proxyPort}`,
                targets: targets.map((t: any) => ({
                    targetId: t.targetId,
                    ip: t.ip,
                    port: t.port
                }))
            };
        });
    }
});

const updatePublicResource = operationTool({
    name: "update_public_resource",
    title: "Update public resource",
    description: `Change a public resource's settings: name, domain/subdomain, enabled, sign-in (sso), whether rules apply, email whitelist on/off, headers sent to the backend, load balancing, sticky sessions, TLS server name, identity headers, maintenance page, mTLS, request logging, and the shared resource policy (resourcePolicyId). Only the fields you pass change. For roles/users/passwords use set_public_resource_auth or grant/revoke_public_resource_access. Docs: ${DOCS.auth}`,
    kind: "write",
    idempotent: true,
    op: UPDATE
});

const deletePublicResource = operationTool({
    name: "delete_public_resource",
    title: "Delete public resource",
    description:
        "Delete a public resource and its targets, rules and access settings. Its URL stops working immediately. Confirm with the user first.",
    kind: "destructive",
    op: "DELETE /public-resource/{resourceId}"
});

const setPublicResourceAuth = defineTool({
    name: "set_public_resource_auth",
    title: "Set public resource authentication",
    description: `Set how users authenticate to a public resource. Every field is optional and only what you pass changes; lists replace the current ones. sso: require a Pangolin sign-in. roleIds/userIds: who may sign in (replaces the list). password / pincode: a shared password or PIN (null removes). emails: one-time-code access for these emails (email whitelist; [] turns it off). headerAuth: a static basic-auth header for scripts (null removes). When a shared resource policy is attached, these override it. Docs: ${DOCS.auth}`,
    kind: "destructive",
    idempotent: true,
    operations: [
        UPDATE,
        "POST /public-resource/{resourceId}/roles",
        "POST /public-resource/{resourceId}/users",
        "POST /public-resource/{resourceId}/password",
        "POST /public-resource/{resourceId}/pincode",
        "POST /public-resource/{resourceId}/whitelist",
        "POST /public-resource/{resourceId}/header-auth"
    ],
    input: (c) =>
        z.object({
            resourceId: z.number().int().positive(),
            sso: z.boolean().optional(),
            roleIds: c
                .field("POST /public-resource/{resourceId}/roles", "roleIds")
                .optional(),
            userIds: c
                .field("POST /public-resource/{resourceId}/users", "userIds")
                .optional(),
            password: c
                .field(
                    "POST /public-resource/{resourceId}/password",
                    "password"
                )
                .optional(),
            pincode: c
                .field("POST /public-resource/{resourceId}/pincode", "pincode")
                .optional(),
            emails: c
                .field("POST /public-resource/{resourceId}/whitelist", "emails")
                .optional(),
            headerAuth: z
                .object({
                    user: unwrapNullable(
                        c.field(
                            "POST /public-resource/{resourceId}/header-auth",
                            "user"
                        )
                    ),
                    password: unwrapNullable(
                        c.field(
                            "POST /public-resource/{resourceId}/header-auth",
                            "password"
                        )
                    ),
                    extendedCompatibility: z.boolean().optional()
                })
                .nullable()
                .optional()
        }),
    run: async (input, ctx, raw) => {
        const params = { resourceId: input.resourceId };
        const done: string[] = [];
        const settings = compact({
            sso: input.sso,
            emailWhitelistEnabled:
                raw.emails === undefined
                    ? undefined
                    : (raw.emails as unknown[]).length > 0
        });
        if (Object.keys(settings).length) {
            await ctx.api.call(UPDATE, { params, body: settings });
            done.push(`updated ${Object.keys(settings).join(", ")}`);
        }
        if (raw.roleIds !== undefined) {
            await ctx.api.call("POST /public-resource/{resourceId}/roles", {
                params,
                body: { roleIds: raw.roleIds }
            });
            done.push("set roles");
        }
        if (raw.userIds !== undefined) {
            await ctx.api.call("POST /public-resource/{resourceId}/users", {
                params,
                body: { userIds: raw.userIds }
            });
            done.push("set users");
        }
        if (raw.password !== undefined) {
            await ctx.api.call("POST /public-resource/{resourceId}/password", {
                params,
                body: { password: raw.password }
            });
            done.push(
                raw.password === null ? "removed password" : "set password"
            );
        }
        if (raw.pincode !== undefined) {
            await ctx.api.call("POST /public-resource/{resourceId}/pincode", {
                params,
                body: { pincode: raw.pincode }
            });
            done.push(raw.pincode === null ? "removed PIN" : "set PIN");
        }
        if (raw.emails !== undefined) {
            await ctx.api.call("POST /public-resource/{resourceId}/whitelist", {
                params,
                body: { emails: raw.emails }
            });
            done.push("set email whitelist");
        }
        if (input.headerAuth !== undefined) {
            await ctx.api.call(
                "POST /public-resource/{resourceId}/header-auth",
                {
                    params,
                    body: input.headerAuth
                        ? {
                              user: input.headerAuth.user as string,
                              password: input.headerAuth.password as string,
                              extendedCompatibility:
                                  input.headerAuth.extendedCompatibility ?? null
                          }
                        : {
                              user: null,
                              password: null,
                              extendedCompatibility: null
                          }
                }
            );
            done.push(
                input.headerAuth ? "set header auth" : "removed header auth"
            );
        }
        return { resourceId: input.resourceId, done };
    }
});

const grantPublicResourceAccess = defineTool({
    name: "grant_public_resource_access",
    title: "Grant access to a public resource",
    description:
        "Let more roles, users or emails into a public resource, keeping who already has access. Emails use the email whitelist (one-time codes) and turn it on.",
    kind: "write",
    idempotent: true,
    operations: [
        "POST /public-resource/{resourceId}/roles/add",
        "POST /public-resource/{resourceId}/users/add",
        "POST /public-resource/{resourceId}/whitelist/add",
        UPDATE
    ],
    input: () =>
        z.object({
            resourceId: z.number().int().positive(),
            roleIds: z.array(z.number().int()).optional(),
            userIds: z.array(z.string()).optional(),
            emails: z.array(z.string()).optional()
        }),
    run: async ({ resourceId, roleIds, userIds, emails }, ctx) => {
        const params = { resourceId };
        for (const roleId of roleIds ?? []) {
            await ignoreConflict(
                ctx.api.call("POST /public-resource/{resourceId}/roles/add", {
                    params,
                    body: { roleId }
                })
            );
        }
        for (const userId of userIds ?? []) {
            await ignoreConflict(
                ctx.api.call("POST /public-resource/{resourceId}/users/add", {
                    params,
                    body: { userId }
                })
            );
        }
        if (emails?.length) {
            await ctx.api.call(UPDATE, {
                params,
                body: { emailWhitelistEnabled: true }
            });
            for (const email of emails) {
                await ignoreConflict(
                    ctx.api.call(
                        "POST /public-resource/{resourceId}/whitelist/add",
                        { params, body: { email } }
                    )
                );
            }
        }
        return { resourceId, granted: { roleIds, userIds, emails } };
    }
});

const revokePublicResourceAccess = defineTool({
    name: "revoke_public_resource_access",
    title: "Revoke access to a public resource",
    description:
        "Remove roles, users or whitelisted emails from a public resource. Existing sessions may last until they expire; revoke them with revoke_resource_session.",
    kind: "destructive",
    idempotent: true,
    operations: [
        "POST /public-resource/{resourceId}/roles/remove",
        "POST /public-resource/{resourceId}/users/remove",
        "POST /public-resource/{resourceId}/whitelist/remove"
    ],
    input: () =>
        z.object({
            resourceId: z.number().int().positive(),
            roleIds: z.array(z.number().int()).optional(),
            userIds: z.array(z.string()).optional(),
            emails: z.array(z.string()).optional()
        }),
    run: async ({ resourceId, roleIds, userIds, emails }, ctx) => {
        const params = { resourceId };
        for (const roleId of roleIds ?? []) {
            await ctx.api.call(
                "POST /public-resource/{resourceId}/roles/remove",
                { params, body: { roleId } }
            );
        }
        for (const userId of userIds ?? []) {
            await ctx.api.call(
                "POST /public-resource/{resourceId}/users/remove",
                { params, body: { userId } }
            );
        }
        for (const email of emails ?? []) {
            await ctx.api.call(
                "POST /public-resource/{resourceId}/whitelist/remove",
                { params, body: { email } }
            );
        }
        return { resourceId, revoked: { roleIds, userIds, emails } };
    }
});

// --- targets ---------------------------------------------------------------

const listTargets = operationTool({
    name: "list_targets",
    title: "List targets",
    description: `List a public resource's targets: the backends (site + host + port) its traffic goes to, with health check settings and status. Docs: ${DOCS.targets}`,
    kind: "read",
    op: "GET /public-resource/{resourceId}/targets"
});

const addTarget = operationTool({
    name: "add_target",
    title: "Add target",
    description: `Add a backend to a public resource: the site it is reached through, the host or IP as seen from that site, and the port. Several targets load-balance; path/pathMatchType/rewritePath route parts of the URL to different targets; hc* fields set up a health check so unhealthy targets are taken out of rotation. Docs: ${DOCS.targets}`,
    kind: "write",
    op: ADD_TARGET
});

const updateTarget = operationTool({
    name: "update_target",
    title: "Update target",
    description:
        "Change a target's site, host, port, method, path routing or health check.",
    kind: "write",
    idempotent: true,
    op: "POST /target/{targetId}"
});

const deleteTarget = operationTool({
    name: "delete_target",
    title: "Delete target",
    description:
        "Remove a target from its public resource. If it was the last one, the resource has nowhere to send traffic.",
    kind: "destructive",
    op: "DELETE /target/{targetId}"
});

// --- rules -------------------------------------------------------------------

const listRules = operationTool({
    name: "list_resource_rules",
    title: "List resource rules",
    description: `List a public resource's rules. Rules run before authentication, in priority order: ACCEPT lets the request in without auth, DROP blocks it, PASS sends it on to normal auth. They only apply when the resource has applyRules on. Docs: ${DOCS.rules}`,
    kind: "read",
    op: "GET /public-resource/{resourceId}/rules"
});

const createRule = operationTool({
    name: "create_resource_rule",
    title: "Create resource rule",
    description: `Add a rule to a public resource, e.g. ACCEPT PATH /api/health (a health endpoint without auth), DROP COUNTRY CN, ACCEPT CIDR 10.0.0.0/8, DROP ASN AS12345. Lower priority numbers run first. Turn rules on with update_public_resource applyRules=true. Docs: ${DOCS.rules}`,
    kind: "write",
    op: "PUT /public-resource/{resourceId}/rule"
});

const updateRule = operationTool({
    name: "update_resource_rule",
    title: "Update resource rule",
    description:
        "Change a public resource rule's action, match, value, priority or enabled state.",
    kind: "write",
    idempotent: true,
    op: "POST /public-resource/{resourceId}/rule/{ruleId}"
});

const deleteRule = operationTool({
    name: "delete_resource_rule",
    title: "Delete resource rule",
    description: "Delete a rule from a public resource.",
    kind: "destructive",
    op: "DELETE /public-resource/{resourceId}/rule/{ruleId}"
});

// --- policies (shared auth settings) ------------------------------------------

const listPolicies = operationTool({
    name: "list_resource_policies",
    title: "List resource policies",
    description: `List shared resource policies: authentication and rule settings (SSO, roles, users, password, PIN, email whitelist, rules, mTLS) that many public resources can share. Docs: ${DOCS.policies}`,
    kind: "read",
    op: "GET /org/{orgId}/resource-policies"
});

const createPolicy = operationTool({
    name: "create_resource_policy",
    title: "Create resource policy",
    description: `Create a shared resource policy, then attach it to public resources with update_public_resource resourcePolicyId. Changing the policy changes every resource using it. Docs: ${DOCS.policies}`,
    kind: "write",
    op: "POST /org/{orgId}/resource-policy"
});

const deletePolicy = operationTool({
    name: "delete_resource_policy",
    title: "Delete resource policy",
    description: "Delete a shared resource policy.",
    kind: "destructive",
    op: "DELETE /resource-policy/{resourcePolicyId}"
});

const POLICY = "GET /resource-policy/{resourcePolicyId}" as const;
const POLICY_BY_NICE = "GET /org/{orgId}/resource-policy/{niceId}" as const;
const POLICY_UPDATE = "POST /resource-policy/{resourcePolicyId}" as const;
const POLICY_ACCESS =
    "POST /resource-policy/{resourcePolicyId}/access-control" as const;
const POLICY_PASSWORD =
    "POST /resource-policy/{resourcePolicyId}/password" as const;
const POLICY_PINCODE =
    "POST /resource-policy/{resourcePolicyId}/pincode" as const;
const POLICY_WHITELIST =
    "POST /resource-policy/{resourcePolicyId}/whitelist" as const;
const POLICY_HEADER_AUTH =
    "POST /resource-policy/{resourcePolicyId}/header-auth" as const;
const POLICY_RULES = "POST /resource-policy/{resourcePolicyId}/rules" as const;

const getPolicy = defineTool({
    name: "get_resource_policy",
    title: "Get resource policy",
    description: `Get a shared resource policy with everything in it: SSO, allowed roles and users, the identity provider users skip to, whether a password, PIN or header auth is set, the email whitelist, rules and mTLS. Pass resourcePolicyId, or orgId and the niceId from a dashboard URL. Docs: ${DOCS.policies}`,
    kind: "read",
    operations: [POLICY, POLICY_BY_NICE],
    input: () =>
        z.object({
            resourcePolicyId: z.number().int().positive().optional(),
            orgId: orgIdInput.optional(),
            niceId: z
                .string()
                .optional()
                .describe("Readable policy ID; needs orgId too.")
        }),
    run: async ({ resourcePolicyId, orgId, niceId }, ctx) => {
        if (resourcePolicyId) {
            return ctx.api.call(POLICY, { params: { resourcePolicyId } });
        }
        if (orgId && niceId) {
            return ctx.api.call(POLICY_BY_NICE, { params: { orgId, niceId } });
        }
        throw new Error("Pass resourcePolicyId, or orgId and niceId");
    }
});

const updatePolicy = defineTool({
    name: "update_resource_policy",
    title: "Update resource policy",
    description: `Change a shared resource policy. Every resource using it changes too. Every field is optional and only what you pass changes; lists replace the current ones. name / niceId / mtlsEnabled: the policy itself. sso, roleIds, userIds, skipToIdpId: who may sign in, and the identity provider to send them straight to. password / pincode: a shared password or 6-digit PIN (null removes). emails: one-time-code access for these emails or *@domain patterns ([] turns it off). headerAuth: a static basic-auth header for scripts (null removes). applyRules / rules: the rule list (replaces all rules). Docs: ${DOCS.policies}`,
    kind: "destructive",
    idempotent: true,
    operations: [
        POLICY,
        POLICY_UPDATE,
        POLICY_ACCESS,
        POLICY_PASSWORD,
        POLICY_PINCODE,
        POLICY_WHITELIST,
        POLICY_HEADER_AUTH,
        POLICY_RULES
    ],
    input: (c) =>
        z.object({
            resourcePolicyId: z.number().int().positive(),
            name: c.field(POLICY_UPDATE, "name").optional(),
            niceId: c.field(POLICY_UPDATE, "niceId").optional(),
            mtlsEnabled: c.field(POLICY_UPDATE, "mtlsEnabled").optional(),
            sso: c.field(POLICY_ACCESS, "sso").optional(),
            roleIds: c.field(POLICY_ACCESS, "roleIds").optional(),
            userIds: c.field(POLICY_ACCESS, "userIds").optional(),
            skipToIdpId: c.field(POLICY_ACCESS, "skipToIdpId").optional(),
            password: c.field(POLICY_PASSWORD, "password").optional(),
            pincode: c.field(POLICY_PINCODE, "pincode").optional(),
            emails: c.field(POLICY_WHITELIST, "emails").optional(),
            headerAuth: c.field(POLICY_HEADER_AUTH, "headerAuth").optional(),
            applyRules: c.field(POLICY_RULES, "applyRules").optional(),
            rules: c.field(POLICY_RULES, "rules").optional()
        }),
    run: async (input, ctx, raw) => {
        const params = { resourcePolicyId: input.resourcePolicyId };
        const done: string[] = [];

        const settings = compact({
            name: input.name,
            niceId: input.niceId,
            mtlsEnabled: input.mtlsEnabled
        });
        if (Object.keys(settings).length) {
            await ctx.api.call(POLICY_UPDATE, { params, body: settings });
            done.push(`updated ${Object.keys(settings).join(", ")}`);
        }

        const accessFields = ["sso", "roleIds", "userIds", "skipToIdpId"];
        const needsCurrent =
            accessFields.some((f) => raw[f] !== undefined) ||
            (raw.rules === undefined) !== (raw.applyRules === undefined);
        const current: any = needsCurrent
            ? await ctx.api.call(POLICY, { params })
            : undefined;

        if (accessFields.some((f) => raw[f] !== undefined)) {
            // the route sets all of these at once: keep what wasn't passed
            await ctx.api.call(POLICY_ACCESS, {
                params,
                body: {
                    sso: raw.sso ?? current.sso,
                    roleIds:
                        raw.roleIds ??
                        (current.roles ?? []).map((r: any) => r.roleId),
                    userIds:
                        raw.userIds ??
                        (current.users ?? []).map((u: any) => u.userId),
                    skipToIdpId:
                        raw.skipToIdpId !== undefined
                            ? raw.skipToIdpId
                            : (current.idpId ?? null)
                }
            });
            done.push("set access control");
        }
        if (raw.password !== undefined) {
            await ctx.api.call(POLICY_PASSWORD, {
                params,
                body: { password: raw.password }
            });
            done.push(
                raw.password === null ? "removed password" : "set password"
            );
        }
        if (raw.pincode !== undefined) {
            await ctx.api.call(POLICY_PINCODE, {
                params,
                body: { pincode: raw.pincode }
            });
            done.push(raw.pincode === null ? "removed PIN" : "set PIN");
        }
        if (raw.emails !== undefined) {
            const emails = raw.emails as unknown[];
            await ctx.api.call(POLICY_WHITELIST, {
                params,
                body: { emailWhitelistEnabled: emails.length > 0, emails }
            });
            done.push("set email whitelist");
        }
        if (raw.headerAuth !== undefined) {
            await ctx.api.call(POLICY_HEADER_AUTH, {
                params,
                body: { headerAuth: raw.headerAuth }
            });
            done.push(
                raw.headerAuth === null
                    ? "removed header auth"
                    : "set header auth"
            );
        }
        if (raw.rules !== undefined || raw.applyRules !== undefined) {
            await ctx.api.call(POLICY_RULES, {
                params,
                body: {
                    applyRules: raw.applyRules ?? current.applyRules,
                    rules:
                        raw.rules ??
                        (current.rules ?? []).map((r: any) =>
                            compact({
                                ruleId: r.ruleId,
                                action: r.action,
                                match: r.match,
                                value: r.value,
                                priority: r.priority,
                                enabled: r.enabled
                            })
                        )
                }
            });
            done.push("set rules");
        }
        return { done };
    }
});

// --- share links and sessions ---------------------------------------------------

const createShareLink = operationTool({
    name: "create_share_link",
    title: "Create share link",
    description: `Create a shareable link (access token) that opens a public resource without signing in, optionally for a limited time (validForSeconds) or a path. The link is returned once. Docs: ${DOCS.links}`,
    kind: "write",
    op: "POST /public-resource/{resourceId}/access-token"
});

const listShareLinks = operationTool({
    name: "list_share_links",
    title: "List share links",
    description: "List the share links (access tokens) of an organization.",
    kind: "read",
    op: "GET /org/{orgId}/access-tokens"
});

const deleteShareLink = operationTool({
    name: "delete_share_link",
    title: "Delete share link",
    description: "Revoke a share link (access token).",
    kind: "destructive",
    op: "DELETE /access-token/{accessTokenId}"
});

const listResourceSessions = operationTool({
    name: "list_resource_sessions",
    title: "List resource sessions",
    description: `List active sessions on the organization's public resources: who is signed in to what, from where. Docs: ${DOCS.sessions}`,
    kind: "read",
    op: "GET /org/{orgId}/resource-sessions"
});

const revokeResourceSession = operationTool({
    name: "revoke_resource_session",
    title: "Revoke resource session",
    description:
        "End a session on a public resource; the user must authenticate again.",
    kind: "destructive",
    op: "DELETE /org/{orgId}/resource-session/{sessionId}"
});

export const publicResourceTools: AnyTool[] = [
    listPublicResources,
    getPublicResource,
    createHttpResource,
    createBrowserAccessResource,
    createTcpUdpResource,
    updatePublicResource,
    deletePublicResource,
    setPublicResourceAuth,
    grantPublicResourceAccess,
    revokePublicResourceAccess,
    listTargets,
    addTarget,
    updateTarget,
    deleteTarget,
    listRules,
    createRule,
    updateRule,
    deleteRule,
    listPolicies,
    getPolicy,
    createPolicy,
    updatePolicy,
    deletePolicy,
    createShareLink,
    listShareLinks,
    deleteShareLink,
    listResourceSessions,
    revokeResourceSession
];
