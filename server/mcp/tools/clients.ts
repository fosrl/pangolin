import { z } from "zod";
import {
    clientUpCommand,
    pangolinCliInstallCommand
} from "@app/lib/installCommands";
import { dashboardLink, defineTool, orgIdInput, type AnyTool } from "../tool";
import { operationTool } from "./factory";

const DOCS = {
    understanding:
        "https://docs.pangolin.net/manage/clients/understanding-clients",
    machine: "https://docs.pangolin.net/manage/clients/machine-clients",
    archiving: "https://docs.pangolin.net/manage/clients/archiving-blocking"
};

const listClients = operationTool({
    name: "list_clients",
    title: "List clients",
    description: `List the clients in an organization: machine clients (servers and automation with an ID and secret) and user devices (the Pangolin apps people sign in to), with online status, platform, traffic and status (active, blocked, archived). Clients connect to private resources. Docs: ${DOCS.understanding}`,
    kind: "read",
    op: "GET /org/{orgId}/clients"
});

const listUserDevices = operationTool({
    name: "list_user_devices",
    title: "List user devices",
    description:
        "List the devices people use to connect (Pangolin apps on Windows, macOS, Linux, iOS, Android), with owner, platform, online status, first/last seen, approval status and whether each meets the organization's device posture requirements (postureStatus). Filter by user, platform, status, online or posture (e.g. failing).",
    kind: "read",
    op: "GET /org/{orgId}/user-devices"
});

const getClient = defineTool({
    name: "get_client",
    title: "Get client",
    description:
        "Get one client (machine client or user device) by clientId, or by orgId and the niceId from a dashboard URL. For user devices this includes what the device reports about its security (posture) and, when the organization requires device posture, whether it passes (postureStatus) and which requirements it meets (postureChecks): a device that fails one can't connect.",
    kind: "read",
    operations: ["GET /client/{clientId}", "GET /org/{orgId}/client/{niceId}"],
    input: () =>
        z.object({
            clientId: z.number().int().positive().optional(),
            orgId: orgIdInput.optional(),
            niceId: z
                .string()
                .optional()
                .describe("Readable client ID; needs orgId too.")
        }),
    run: async ({ clientId, orgId, niceId }, ctx) => {
        if (clientId) {
            return ctx.api.call("GET /client/{clientId}", {
                params: { clientId }
            });
        }
        if (orgId && niceId) {
            return ctx.api.call("GET /org/{orgId}/client/{niceId}", {
                params: { orgId, niceId }
            });
        }
        throw new Error("Pass clientId, or orgId and niceId");
    }
});

const getClientHistory = operationTool({
    name: "get_client_history",
    title: "Get client history",
    description:
        "List how a device changed over time, newest first: OS version, hostname and other details, and security checks such as firewall or disk encryption being turned on or off. Use it to find out since when a device fails a posture requirement. Times are when the device reported the change, usually the next time it connected.",
    kind: "read",
    op: "GET /client/{clientId}/history"
});

const createMachineClient = defineTool({
    name: "create_machine_client",
    title: "Create machine client",
    description: `Create a machine client: credentials a server, CI job or other automation uses to connect to private resources without a person signing in. Returns the ID and secret (shown once) and the command to connect. Give it access with grant_private_resource_access (clientIds) or, on Enterprise, roles. Docs: ${DOCS.machine}`,
    kind: "write",
    operations: [
        "GET /org/{orgId}/pick-client-defaults",
        "PUT /org/{orgId}/client"
    ],
    optionalOperations: ["POST /client/{clientId}/private-resources"],
    input: (c) =>
        z.object({
            orgId: orgIdInput,
            name: c.field("PUT /org/{orgId}/client", "name"),
            siteResourceIds: z
                .array(z.number().int())
                .optional()
                .describe("Private resources to give it access to right away.")
        }),
    run: async ({ orgId, name, siteResourceIds }, ctx) => {
        const defaults = await ctx.api.call(
            "GET /org/{orgId}/pick-client-defaults",
            { params: { orgId } }
        );
        const client = await ctx.api.call("PUT /org/{orgId}/client", {
            params: { orgId },
            body: {
                name,
                olmId: defaults.olmId,
                secret: defaults.olmSecret,
                subnet: defaults.subnet,
                type: "olm"
            }
        });
        let access: unknown;
        if (siteResourceIds?.length) {
            access = await ctx.api
                .call("POST /client/{clientId}/private-resources", {
                    params: { clientId: client.clientId },
                    body: { siteResourceIds }
                })
                .then(() => ({ siteResourceIds }))
                .catch(
                    (e: Error) =>
                        `Client created, but granting access failed: ${e.message}`
                );
        }
        const creds = {
            id: defaults.olmId,
            secret: defaults.olmSecret,
            endpoint: ctx.dashboardUrl
        };
        return {
            client: {
                clientId: client.clientId,
                niceId: client.niceId,
                name: client.name,
                address: client.subnet
            },
            credentials: {
                ...creds,
                note: "The secret is shown only this once."
            },
            install: {
                installCli: pangolinCliInstallCommand(true),
                run: clientUpCommand(creds)
            },
            access,
            dashboard: dashboardLink(
                ctx,
                `/${orgId}/settings/clients/machine/${client.niceId}`
            )
        };
    }
});

const updateClient = operationTool({
    name: "update_client",
    title: "Update client",
    description: "Rename a client or change its niceId.",
    kind: "write",
    idempotent: true,
    op: "POST /client/{clientId}"
});

const deleteClient = operationTool({
    name: "delete_client",
    title: "Delete client",
    description:
        "Delete a client; it loses access and can't reconnect. To cut a device off but keep its record, block or archive it instead.",
    kind: "destructive",
    op: "DELETE /client/{clientId}"
});

const blockClient = operationTool({
    name: "block_client",
    title: "Block client",
    description: `Block a client (e.g. a lost or compromised device): it is disconnected and can't reconnect until unblocked. Docs: ${DOCS.archiving}`,
    kind: "destructive",
    op: "POST /client/{clientId}/block"
});

const unblockClient = operationTool({
    name: "unblock_client",
    title: "Unblock client",
    description: "Let a blocked client connect again.",
    kind: "write",
    op: "POST /client/{clientId}/unblock"
});

const archiveClient = operationTool({
    name: "archive_client",
    title: "Archive client",
    description: `Archive a client that is no longer used: hidden from the default lists, and it can't connect until unarchived. Docs: ${DOCS.archiving}`,
    kind: "destructive",
    op: "POST /client/{clientId}/archive"
});

const unarchiveClient = operationTool({
    name: "unarchive_client",
    title: "Unarchive client",
    description: "Restore an archived client.",
    kind: "write",
    op: "POST /client/{clientId}/unarchive"
});

const disconnectClient = operationTool({
    name: "disconnect_client",
    title: "Disconnect client",
    description:
        "Disconnect a connected client now. It stays disconnected until started again on the device.",
    kind: "destructive",
    op: "POST /client/{clientId}/disconnect"
});

const restartClient = operationTool({
    name: "restart_client",
    title: "Restart client connection",
    description:
        "Make a connected client tear down and rebuild its tunnel; useful when a device is online but can't reach resources.",
    kind: "write",
    op: "POST /client/{clientId}/restart"
});

const regenerateClientSecret = defineTool({
    name: "regenerate_client_secret",
    title: "Regenerate machine client secret",
    description:
        "Issue a new secret for a machine client (e.g. after a leak). Returns the new credentials (shown once). With disconnect=true (default) the client is cut off until restarted with the new secret.",
    kind: "destructive",
    operations: [
        "GET /client/{clientId}",
        "GET /org/{orgId}/pick-client-defaults",
        "POST /re-key/{clientId}/regenerate-client-secret"
    ],
    input: () =>
        z.object({
            clientId: z.number().int().positive(),
            disconnect: z.boolean().optional()
        }),
    run: async ({ clientId, disconnect }, ctx) => {
        const client = await ctx.api.call("GET /client/{clientId}", {
            params: { clientId }
        });
        // the dashboard takes a fresh secret from pick-client-defaults too
        const defaults = await ctx.api.call(
            "GET /org/{orgId}/pick-client-defaults",
            { params: { orgId: client.orgId } }
        );
        const rekey = await ctx.api.call(
            "POST /re-key/{clientId}/regenerate-client-secret",
            {
                params: { clientId },
                body: {
                    secret: defaults.olmSecret,
                    disconnect: disconnect ?? true
                }
            }
        );
        const creds = {
            id: rekey?.olmId ?? client.olmId,
            secret: defaults.olmSecret,
            endpoint: ctx.dashboardUrl
        };
        return {
            clientId,
            credentials: creds,
            run: clientUpCommand(creds),
            note: "Shown only once."
        };
    }
});

const setMachineClientRoles = operationTool({
    name: "set_machine_client_roles",
    title: "Set machine client roles",
    description:
        "Set the roles of a machine client, replacing its current ones; it gets the private resources those roles can reach. An empty list removes all roles.",
    kind: "destructive",
    idempotent: true,
    op: "POST /client/{clientId}/roles"
});

export const clientTools: AnyTool[] = [
    listClients,
    listUserDevices,
    getClient,
    getClientHistory,
    createMachineClient,
    updateClient,
    deleteClient,
    blockClient,
    unblockClient,
    archiveClient,
    unarchiveClient,
    disconnectClient,
    restartClient,
    regenerateClientSecret,
    setMachineClientRoles
];
