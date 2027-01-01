import { z } from "zod";
import { ignoreConflict } from "../apiCaller";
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
    overview:
        "https://docs.pangolin.net/manage/resources/understanding-resources",
    host: "https://docs.pangolin.net/manage/resources/private/host",
    cidr: "https://docs.pangolin.net/manage/resources/private/cidr",
    http: "https://docs.pangolin.net/manage/resources/private/private-http",
    ssh: "https://docs.pangolin.net/manage/resources/private/ssh",
    exitNode: "https://docs.pangolin.net/manage/resources/private/exit-node",
    aiGateway: "https://docs.pangolin.net/manage/resources/private/ai-gateway",
    auth: "https://docs.pangolin.net/manage/resources/private/authentication",
    ports: "https://docs.pangolin.net/manage/resources/private/port-restrictions",
    alias: "https://docs.pangolin.net/manage/resources/private/alias",
    multiSite:
        "https://docs.pangolin.net/manage/resources/private/multi-site-routing"
};

const CREATE: OperationKey = "PUT /org/{orgId}/private-resource";

export const privateResourceLink = (
    ctx: ToolContext,
    orgId: string,
    niceId?: string
) =>
    niceId
        ? dashboardLink(ctx, `/${orgId}/settings/resources/private/${niceId}`)
        : dashboardLink(ctx, `/${orgId}/settings/resources/private`);

/** descriptions for the create route's fields, which have none of their own */
const FIELD_TEXT: Record<string, string> = {
    siteIds: `Sites the resource is reached through (see list_sites). More than one gives failover. Docs: ${DOCS.multiSite}`,
    alias: `A hostname clients use for it, e.g. "db.internal". Required when the destination is a hostname rather than an IP. Docs: ${DOCS.alias}`,
    tcpPortRangeString: `TCP ports clients may reach: "*" for all (default), "" for none, or a list/ranges like "80,443,8000-8100". Docs: ${DOCS.ports}`,
    udpPortRangeString: `UDP ports clients may reach: "*" for all (default), "" for none, or a list/ranges like "53,51820".`,
    disableIcmp: "Block ping (ICMP) to the destination.",
    roleIds:
        "Roles whose members' devices may reach it (see list_roles). Admins are included automatically.",
    userIds: "Users whose devices may reach it (see list_users).",
    clientIds:
        "Machine clients (servers, automation) that may reach it (see list_clients)."
};

/** builds a create tool for one private resource mode */
function createPrivateResourceTool(opts: {
    name: string;
    title: string;
    mode: "host" | "cidr" | "http" | "ssh" | "gateway" | "inference";
    description: string;
    fields: readonly string[];
    describe?: Record<string, string>;
    /** fields the tool requires though the route marks them optional */
    required?: readonly string[];
    fixed?: Record<string, unknown>;
}): AnyTool {
    const accessFields = ["roleIds", "userIds", "clientIds"];
    return defineTool<z.ZodObject>({
        name: opts.name,
        title: opts.title,
        description: opts.description,
        kind: "write",
        operations: [CREATE],
        input: (c: OperationCatalog) => {
            const shape: Record<string, z.ZodType> = {
                orgId: orgIdInput,
                name: c.field(CREATE, "name"),
                niceId: c.field(CREATE, "niceId")
            };
            for (const f of [...opts.fields, ...accessFields]) {
                let s = c.field(CREATE, f);
                if (accessFields.includes(f)) s = s.optional();
                const text = opts.describe?.[f] ?? FIELD_TEXT[f];
                if (text) s = s.describe(text);
                shape[f] = s;
            }
            for (const f of opts.required ?? []) {
                const s: any = shape[f];
                shape[f] = s?.unwrap ? s.unwrap() : s;
                if (opts.describe?.[f] ?? FIELD_TEXT[f]) {
                    shape[f] = shape[f].describe(
                        (opts.describe?.[f] ?? FIELD_TEXT[f])!
                    );
                }
            }
            return z.object(shape);
        },
        run: async (_input, ctx, raw) => {
            const body: Record<string, unknown> = {
                ...(opts.fixed ?? {}),
                mode: opts.mode,
                roleIds: [],
                userIds: [],
                clientIds: []
            };
            for (const f of [
                "name",
                "niceId",
                ...opts.fields,
                ...accessFields
            ]) {
                if (raw[f] !== undefined) body[f] = raw[f];
            }
            const orgId = raw.orgId as string;
            const created = await ctx.api.call(CREATE, {
                params: { orgId },
                body
            });
            // aliasAddress is left out on purpose: it's the internal address
            // an alias resolves to inside the tunnel, never something users
            // connect to
            const reachAt = created.alias ?? created.destination;
            return {
                privateResource: compact({
                    siteResourceId: created.siteResourceId,
                    niceId: created.niceId,
                    name: created.name,
                    mode: created.mode,
                    destination: created.destination,
                    alias: created.alias
                }),
                next: `Users with access reach it at ${
                    reachAt ? `"${reachAt}"` : "its destination"
                } from a connected Pangolin client${
                    created.alias && created.destination
                        ? ` (or at its destination "${created.destination}")`
                        : ""
                }. ${
                    created.alias
                        ? ""
                        : "It has no alias; that's fine for an IP destination."
                }`.trim(),
                dashboard: privateResourceLink(ctx, orgId, created.niceId)
            };
        }
    });
}

const createHost = createPrivateResourceTool({
    name: "create_private_host_resource",
    title: "Create private host resource",
    mode: "host",
    description: `Give connected clients access to one machine on a site's network, by IP or hostname (like a VPN, but only to that host and only for allowed users, roles and machines). Optionally limit the TCP/UDP ports and give it an alias hostname. Docs: ${DOCS.host}`,
    fields: [
        "siteIds",
        "destination",
        "alias",
        "tcpPortRangeString",
        "udpPortRangeString",
        "disableIcmp",
        "jit"
    ],
    required: ["siteIds", "destination"],
    describe: {
        destination:
            'The host as seen from the site: an IPv4 address ("10.0.0.5") or hostname ("nas.lan", then alias is required).'
    }
});

const createCidr = createPrivateResourceTool({
    name: "create_private_cidr_resource",
    title: "Create private network (CIDR) resource",
    mode: "cidr",
    description: `Give connected clients access to a whole IP range on a site's network, e.g. 192.168.1.0/24 (subnet routing). cidrAlias maps it to another range of the same size when ranges overlap across sites. Docs: ${DOCS.cidr}`,
    fields: [
        "siteIds",
        "destination",
        "cidrAlias",
        "tcpPortRangeString",
        "udpPortRangeString",
        "disableIcmp",
        "jit"
    ],
    required: ["siteIds", "destination"],
    describe: {
        destination: 'The range, in CIDR notation, e.g. "192.168.1.0/24".'
    }
});

const createPrivateHttp = createPrivateResourceTool({
    name: "create_private_http_resource",
    title: "Create private HTTP resource",
    mode: "http",
    description: `A private reverse proxy: a web app on a domain name that only connected clients with access can open, with TLS optionally terminated at the site. Needs a domain (list_domains). Docs: ${DOCS.http}`,
    fields: [
        "siteIds",
        "destination",
        "destinationPort",
        "scheme",
        "ssl",
        "domainId",
        "subdomain",
        "jit"
    ],
    required: [
        "siteIds",
        "destination",
        "destinationPort",
        "scheme",
        "domainId"
    ],
    describe: {
        destination: "The backend's host or IP as seen from the site.",
        destinationPort: "The backend's port.",
        scheme: "http or https: how the site talks to the backend.",
        ssl: "Serve HTTPS to clients (TLS at the site edge).",
        domainId: "Domain for the app's hostname (see list_domains).",
        subdomain: "Subdomain under that domain."
    }
});

const createSsh = createPrivateResourceTool({
    name: "create_private_ssh_resource",
    title: "Create private SSH resource",
    mode: "ssh",
    description: `Let users SSH to a host through the Pangolin client (pangolin ssh), with access by role. authDaemonMode/pamMode choose how users get accounts on the host (Pangolin can create them and push keys); "native" needs no destination. Docs: ${DOCS.ssh}`,
    fields: [
        "siteIds",
        "destination",
        "destinationPort",
        "alias",
        "authDaemonMode",
        "authDaemonPort",
        "pamMode"
    ],
    required: ["siteIds"],
    describe: {
        destination: "The host's IP or hostname as seen from the site.",
        destinationPort: "SSH port (default 22)."
    }
});

const createExitNode = createPrivateResourceTool({
    name: "create_exit_node_resource",
    title: "Create exit node resource",
    mode: "gateway",
    description: `Route all of a client's internet traffic out through a site (a full-tunnel exit node), e.g. for a fixed egress IP or to browse from the office network. Docs: ${DOCS.exitNode}`,
    fields: ["siteIds"],
    required: ["siteIds"]
});

const createPrivateAi = createPrivateResourceTool({
    name: "create_private_ai_gateway_resource",
    title: "Create private AI gateway resource",
    mode: "inference",
    description: `Give connected clients an AI API (OpenAI/Anthropic/Gemini-compatible) through the tunnel, authenticated by their device identity, with your providers' keys kept in Pangolin. Attach providers from list_ai_providers. Docs: ${DOCS.aiGateway}`,
    fields: ["aiProviders", "allowAiTranslation", "domainId", "subdomain"],
    required: ["aiProviders"]
});

const listPrivateResources = operationTool({
    name: "list_private_resources",
    title: "List private resources",
    description: `List the private resources in an organization: hosts, networks, private web apps, SSH targets, exit nodes and AI gateways on sites, reachable only from connected Pangolin clients with access. Filter by mode, site, name (query) or labels. Docs: ${DOCS.overview}`,
    kind: "read",
    op: "GET /org/{orgId}/private-resources"
});

const getPrivateResource = defineTool({
    name: "get_private_resource",
    title: "Get private resource",
    description:
        "Get a private resource with who can reach it: its settings plus the roles, users and machine clients with access. Pass siteResourceId, or orgId and the niceId from a dashboard URL.",
    kind: "read",
    operations: [
        "GET /private-resource/{resourceId}",
        "GET /org/{orgId}/private-resource/{niceId}",
        "GET /private-resource/{resourceId}/roles",
        "GET /private-resource/{resourceId}/users",
        "GET /private-resource/{resourceId}/clients"
    ],
    input: () =>
        z.object({
            siteResourceId: z
                .number()
                .int()
                .positive()
                .optional()
                .describe("The private resource's ID (siteResourceId)."),
            orgId: orgIdInput.optional(),
            niceId: z
                .string()
                .optional()
                .describe("Readable resource ID; needs orgId too.")
        }),
    run: async (input, ctx) => {
        let siteResourceId = input.siteResourceId;
        if (!siteResourceId) {
            if (!input.orgId || !input.niceId) {
                throw new Error("Pass siteResourceId, or orgId and niceId");
            }
            const found: any = await ctx.api.call(
                "GET /org/{orgId}/private-resource/{niceId}",
                { params: { orgId: input.orgId, niceId: input.niceId } }
            );
            siteResourceId = found.siteResourceId;
        }
        const id: number = siteResourceId!;
        const params = { resourceId: id };
        const [resource, roles, users, clients] = await Promise.all([
            ctx.api.call("GET /private-resource/{resourceId}", { params }),
            ctx.api.call("GET /private-resource/{resourceId}/roles", {
                params
            }),
            ctx.api.call("GET /private-resource/{resourceId}/users", {
                params
            }),
            ctx.api.call("GET /private-resource/{resourceId}/clients", {
                params
            })
        ]);
        return {
            privateResource: resource,
            roles: roles?.roles ?? roles,
            users: users?.users ?? users,
            machineClients: clients?.clients ?? clients,
            dashboard: privateResourceLink(ctx, resource.orgId, resource.niceId)
        };
    }
});

const updatePrivateResource = operationTool({
    name: "update_private_resource",
    title: "Update private resource",
    description: `Change a private resource: name, sites, destination, alias, ports, ICMP, enabled, and so on. Only the fields you pass change; roleIds/userIds/clientIds here replace the lists (prefer grant/revoke_private_resource_access). Docs: ${DOCS.overview}`,
    kind: "write",
    idempotent: true,
    op: "POST /private-resource/{resourceId}",
    omitBodyFields: ["siteId"],
    describe: {
        resourceId: "The private resource's ID (siteResourceId)."
    }
});

const deletePrivateResource = operationTool({
    name: "delete_private_resource",
    title: "Delete private resource",
    description:
        "Delete a private resource; clients lose access to it immediately. Confirm with the user first.",
    kind: "destructive",
    op: "DELETE /private-resource/{resourceId}",
    describe: { resourceId: "The private resource's ID (siteResourceId)." }
});

const accessInput = () =>
    z.object({
        siteResourceId: z.number().int().positive(),
        roleIds: z.array(z.number().int()).optional(),
        userIds: z.array(z.string()).optional(),
        clientIds: z
            .array(z.number().int())
            .optional()
            .describe("Machine clients only; user devices follow their user.")
    });

const grantPrivateAccess = defineTool({
    name: "grant_private_resource_access",
    title: "Grant access to a private resource",
    description: `Let more roles, users or machine clients reach a private resource, keeping existing access. Their connected devices get the route within seconds. Docs: ${DOCS.auth}`,
    kind: "write",
    idempotent: true,
    operations: [
        "POST /private-resource/{resourceId}/roles/add",
        "POST /private-resource/{resourceId}/users/add",
        "POST /private-resource/{resourceId}/clients/add"
    ],
    input: accessInput,
    run: async ({ siteResourceId, roleIds, userIds, clientIds }, ctx) => {
        const params = { resourceId: siteResourceId };
        for (const roleId of roleIds ?? []) {
            await ignoreConflict(
                ctx.api.call("POST /private-resource/{resourceId}/roles/add", {
                    params,
                    body: { roleId }
                })
            );
        }
        for (const userId of userIds ?? []) {
            await ignoreConflict(
                ctx.api.call("POST /private-resource/{resourceId}/users/add", {
                    params,
                    body: { userId }
                })
            );
        }
        for (const clientId of clientIds ?? []) {
            await ignoreConflict(
                ctx.api.call(
                    "POST /private-resource/{resourceId}/clients/add",
                    { params, body: { clientId } }
                )
            );
        }
        return { siteResourceId, granted: { roleIds, userIds, clientIds } };
    }
});

const revokePrivateAccess = defineTool({
    name: "revoke_private_resource_access",
    title: "Revoke access to a private resource",
    description:
        "Remove roles, users or machine clients from a private resource; their devices lose the route.",
    kind: "destructive",
    idempotent: true,
    operations: [
        "POST /private-resource/{resourceId}/roles/remove",
        "POST /private-resource/{resourceId}/users/remove",
        "POST /private-resource/{resourceId}/clients/remove"
    ],
    input: accessInput,
    run: async ({ siteResourceId, roleIds, userIds, clientIds }, ctx) => {
        const params = { resourceId: siteResourceId };
        for (const roleId of roleIds ?? []) {
            await ctx.api.call(
                "POST /private-resource/{resourceId}/roles/remove",
                { params, body: { roleId } }
            );
        }
        for (const userId of userIds ?? []) {
            await ctx.api.call(
                "POST /private-resource/{resourceId}/users/remove",
                { params, body: { userId } }
            );
        }
        for (const clientId of clientIds ?? []) {
            await ctx.api.call(
                "POST /private-resource/{resourceId}/clients/remove",
                { params, body: { clientId } }
            );
        }
        return { siteResourceId, revoked: { roleIds, userIds, clientIds } };
    }
});

export const privateResourceTools: AnyTool[] = [
    listPrivateResources,
    getPrivateResource,
    createHost,
    createCidr,
    createPrivateHttp,
    createSsh,
    createExitNode,
    createPrivateAi,
    updatePrivateResource,
    deletePrivateResource,
    grantPrivateAccess,
    revokePrivateAccess
];
