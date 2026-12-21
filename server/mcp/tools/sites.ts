import { z } from "zod";
import {
    pangolinCliInstallCommand,
    siteDockerRunCommand,
    siteUpCommand
} from "@app/lib/installCommands";
import { generateWireGuardConfig } from "@app/lib/wireguard";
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
    sites: "https://docs.pangolin.net/manage/sites/understanding-sites",
    install: "https://docs.pangolin.net/manage/sites/install-site",
    provisioning: "https://docs.pangolin.net/manage/sites/site-provisioning",
    credentials: "https://docs.pangolin.net/manage/sites/credentials"
};

const siteLink = (ctx: ToolContext, orgId: string, niceId?: string) =>
    niceId
        ? dashboardLink(ctx, `/${orgId}/settings/sites/${niceId}`)
        : dashboardLink(ctx, `/${orgId}/settings/sites`);

const listSites = operationTool({
    name: "list_sites",
    title: "List sites",
    description: `List the sites in an organization. A site is a connection to a remote network (a server, home lab, VPC, Kubernetes cluster...) that resources are reached through. Each has an online status, a type (newt = the Pangolin site connector, wireguard = basic WireGuard, local = the Pangolin server's own network) and traffic counters. Filter by name (query), online status, approval status or labels. Docs: ${DOCS.sites}`,
    kind: "read",
    op: "GET /org/{orgId}/sites"
});

const getSite = defineTool({
    name: "get_site",
    title: "Get site",
    description:
        "Get one site by its numeric siteId or by its niceId (the readable ID in the dashboard URL).",
    kind: "read",
    operations: ["GET /site/{siteId}", "GET /org/{orgId}/site/{niceId}"],
    input: () =>
        z.object({
            siteId: z.number().int().positive().optional(),
            orgId: orgIdInput.optional(),
            niceId: z
                .string()
                .optional()
                .describe("Readable site ID; needs orgId too.")
        }),
    run: async ({ siteId, orgId, niceId }, ctx) => {
        let site: any;
        if (siteId) {
            site = await ctx.api.call("GET /site/{siteId}", {
                params: { siteId }
            });
        } else if (orgId && niceId) {
            site = await ctx.api.call("GET /org/{orgId}/site/{niceId}", {
                params: { orgId, niceId }
            });
        } else {
            throw new Error("Pass siteId, or orgId and niceId");
        }
        return {
            ...site,
            dashboard: siteLink(ctx, site.orgId ?? orgId, site.niceId)
        };
    }
});

const createSite = defineTool({
    name: "create_site",
    title: "Create a site",
    description: `Create a site that connects a remote network to Pangolin with the Pangolin site connector (the recommended site type). Returns the site's ID and secret, which are shown only once, and the commands to install and run the connector on a machine in that network (Linux/macOS shown; Docker, Kubernetes, Windows and others are in the docs and the dashboard). The site comes online once the connector runs. After that, expose services with create_http_resource / create_tcp_udp_resource (public) or create_private_*_resource (private, for clients). To bootstrap many sites without creating each one first, use a site provisioning key instead. Docs: ${DOCS.install}`,
    kind: "write",
    operations: ["PUT /org/{orgId}/site"],
    input: (c) =>
        z.object({
            orgId: orgIdInput,
            name: c.field("PUT /org/{orgId}/site", "name"),
            niceId: c.field("PUT /org/{orgId}/site", "niceId")
        }),
    run: async ({ orgId, name, niceId }, ctx) => {
        const site = await ctx.api.call("PUT /org/{orgId}/site", {
            params: { orgId },
            body: compact({ name, niceId, type: "newt" })
        });
        const creds = {
            id: site.newtId,
            secret: site.secret,
            endpoint: ctx.dashboardUrl
        };
        return {
            site: {
                siteId: site.siteId,
                niceId: site.niceId,
                name: site.name,
                type: site.type
            },
            credentials: {
                ...creds,
                note: "The secret is shown only this once. Give it to the user to store safely; it can be regenerated with regenerate_site_credentials."
            },
            install: {
                installCli: pangolinCliInstallCommand(),
                run: `sudo ${siteUpCommand(creds)}`,
                docker: siteDockerRunCommand(creds),
                moreOptions: DOCS.install
            },
            dashboard: siteLink(ctx, orgId, site.niceId)
        };
    }
});

const createLocalSite = defineTool({
    name: "create_local_site",
    title: "Create a local site",
    description:
        "Create a local site: resources on it are reached from the Pangolin server (or remote node) itself, with no tunnel. Use it when the services run on the same host or network as Pangolin. Not for remote networks; use create_site for those. Self-hosted only unless a remote exit node is given.",
    kind: "write",
    operations: ["PUT /org/{orgId}/site"],
    input: (c) =>
        z.object({
            orgId: orgIdInput,
            name: c.field("PUT /org/{orgId}/site", "name"),
            niceId: c.field("PUT /org/{orgId}/site", "niceId"),
            exitNodeId: c
                .field("PUT /org/{orgId}/site", "exitNodeId")
                .describe(
                    "On Pangolin Cloud: the remote exit node (your own Pangolin node) to serve the site from."
                )
        }),
    run: async (input, ctx) => {
        const site = await ctx.api.call("PUT /org/{orgId}/site", {
            params: { orgId: input.orgId },
            body: compact({
                name: input.name,
                niceId: input.niceId,
                exitNodeId: input.exitNodeId,
                type: "local"
            })
        });
        return {
            site,
            dashboard: siteLink(ctx, input.orgId, site.niceId)
        };
    }
});

const createWireguardSite = defineTool({
    name: "create_basic_wireguard_site",
    title: "Create a basic WireGuard site",
    description:
        "Create a basic WireGuard site: a plain WireGuard peer instead of the Pangolin site connector. Only for devices that can't run the connector (routers, appliances); it supports public resources only, not clients or private resources. Generate a key pair on the device (`wg genkey | tee privatekey | wg pubkey`) and pass the public key. Returns the WireGuard config to load on the device, with its private key left for the user to fill in.",
    kind: "write",
    operations: [
        "GET /org/{orgId}/pick-site-defaults",
        "PUT /org/{orgId}/site"
    ],
    input: (c) =>
        z.object({
            orgId: orgIdInput,
            name: c.field("PUT /org/{orgId}/site", "name"),
            publicKey: z
                .string()
                .min(40)
                .describe("The device's WireGuard public key (base64).")
        }),
    run: async ({ orgId, name, publicKey }, ctx) => {
        const defaults = await ctx.api.call(
            "GET /org/{orgId}/pick-site-defaults",
            { params: { orgId } }
        );
        const site = await ctx.api.call("PUT /org/{orgId}/site", {
            params: { orgId },
            body: {
                name,
                type: "wireguard",
                subnet: defaults.subnet,
                exitNodeId: defaults.exitNodeId,
                pubKey: publicKey
            }
        });
        return {
            site: { siteId: site.siteId, niceId: site.niceId, name: site.name },
            wireguardConfig: generateWireGuardConfig(
                "<the device's private key>",
                defaults.publicKey,
                defaults.subnet,
                defaults.address,
                defaults.endpoint,
                defaults.listenPort
            ),
            dashboard: siteLink(ctx, orgId, site.niceId)
        };
    }
});

const updateSite = operationTool({
    name: "update_site",
    title: "Update site",
    description:
        "Rename a site or change its niceId, Docker socket access (lets the connector discover containers for blueprints) and automatic updates.",
    kind: "write",
    idempotent: true,
    op: "POST /site/{siteId}"
});

const deleteSite = operationTool({
    name: "delete_site",
    title: "Delete site",
    description:
        "Delete a site and everything that depends on it: its targets and private resources stop working. The connector on the remote machine is disconnected. Confirm with the user first.",
    kind: "destructive",
    op: "DELETE /site/{siteId}"
});

const regenerateSiteCredentials = defineTool({
    name: "regenerate_site_credentials",
    title: "Regenerate site credentials",
    description: `Issue a new secret for a site that uses the Pangolin site connector, e.g. when the old one leaked. Returns the new credentials and run command (shown once). With disconnect=true (default) the connector is cut off until it is restarted with the new secret. Docs: ${DOCS.credentials}`,
    kind: "destructive",
    operations: [
        "GET /org/{orgId}/pick-site-defaults",
        "GET /site/{siteId}",
        "POST /re-key/{siteId}/regenerate-site-secret"
    ],
    input: () =>
        z.object({
            siteId: z.number().int().positive(),
            disconnect: z
                .boolean()
                .optional()
                .describe(
                    "Disconnect the connector now so the old secret stops working (default true)."
                )
        }),
    run: async ({ siteId, disconnect }, ctx) => {
        const site = await ctx.api.call("GET /site/{siteId}", {
            params: { siteId }
        });
        if (site.type !== "newt") {
            throw new Error(
                `Site ${siteId} is a ${site.type} site; only sites using the Pangolin site connector have a secret to regenerate.`
            );
        }
        // the dashboard takes a fresh secret from pick-site-defaults too
        const defaults = await ctx.api.call(
            "GET /org/{orgId}/pick-site-defaults",
            { params: { orgId: site.orgId } }
        );
        const rekey = await ctx.api.call(
            "POST /re-key/{siteId}/regenerate-site-secret",
            {
                params: { siteId },
                body: {
                    type: "newt",
                    secret: defaults.newtSecret,
                    disconnect: disconnect ?? true
                }
            }
        );
        const creds = {
            id: rekey?.newtId ?? site.newtId,
            secret: defaults.newtSecret,
            endpoint: ctx.dashboardUrl
        };
        return {
            siteId,
            credentials: creds,
            run: `sudo ${siteUpCommand(creds)}`,
            docker: siteDockerRunCommand(creds),
            note: "Shown only once. Restart the connector with the new secret."
        };
    }
});

const listProvisioningKeys = operationTool({
    name: "list_site_provisioning_keys",
    title: "List site provisioning keys",
    description: `List site provisioning keys: long-lived keys that let many machines register themselves as sites (optionally pending until approved). Docs: ${DOCS.provisioning}`,
    kind: "read",
    op: "GET /org/{orgId}/site-provisioning-keys"
});

const createProvisioningKey = operationTool({
    name: "create_site_provisioning_key",
    title: "Create site provisioning key",
    description: `Create a site provisioning key for bootstrapping many sites (fleets, golden images, CI) without creating each site first. Set maxBatchSize to cap how many sites it can create (null = unlimited), validUntil to expire it, and approveNewSites=false to hold new sites as pending until approved. The key is returned once. Docs: ${DOCS.provisioning}`,
    kind: "write",
    op: "PUT /org/{orgId}/site-provisioning-key"
});

const deleteProvisioningKey = operationTool({
    name: "delete_site_provisioning_key",
    title: "Delete site provisioning key",
    description:
        "Delete a site provisioning key. Sites it already created keep working.",
    kind: "destructive",
    op: "DELETE /org/{orgId}/site-provisioning-key/{siteProvisioningKeyId}"
});

const restartSite = operationTool({
    name: "restart_site",
    title: "Restart site connector",
    description:
        "Tell a site's connector to restart its tunnel. Try this when a site shows offline or its resources stop responding though the machine is up. The site must be online to receive the command; check get_site afterwards.",
    kind: "write",
    op: "POST /site/{siteId}/restart"
});

const approveSite = operationTool({
    name: "approve_site",
    title: "Approve pending site",
    description:
        "Approve a site that is waiting for approval (sites created with a provisioning key that requires it). Until approved, the site can't connect. Find them with list_sites and the approval status filter.",
    kind: "write",
    op: "POST /site/{siteId}/approve"
});

const rejectSite = operationTool({
    name: "reject_site",
    title: "Reject pending site",
    description:
        "Reject a site that is waiting for approval, so it can't connect. Confirm with the user first.",
    kind: "destructive",
    op: "POST /site/{siteId}/reject"
});

export const siteTools: AnyTool[] = [
    restartSite,
    approveSite,
    rejectSite,
    listSites,
    getSite,
    createSite,
    createLocalSite,
    createWireguardSite,
    updateSite,
    deleteSite,
    regenerateSiteCredentials,
    listProvisioningKeys,
    createProvisioningKey,
    deleteProvisioningKey
];
