import { z } from "zod";
import { build } from "@server/build";
import { defineTool, type AnyTool, type ToolContext } from "../tool";
import { operationTool } from "./factory";

const DOCS = {
    healthChecks: "https://docs.pangolin.net/manage/alerting/health-checks",
    alertRules: "https://docs.pangolin.net/manage/alerting/alert-rules",
    labels: "https://docs.pangolin.net/manage/labels",
    redirects: "https://docs.pangolin.net/manage/redirects",
    dnsFiltering:
        "https://docs.pangolin.net/manage/internet-security/understanding-dns-filtering",
    dnsLists:
        "https://docs.pangolin.net/manage/internet-security/dns-filtering/dns-lists",
    streaming: "https://docs.pangolin.net/manage/analytics/streaming",
    remoteNodes:
        "https://docs.pangolin.net/manage/remote-node/understanding-nodes",
    clientSettings:
        "https://docs.pangolin.net/manage/clients/server-side-settings"
};

// --- health checks and alerts ---------------------------------------------------------

const listHealthChecks = operationTool({
    name: "list_health_checks",
    title: "List health checks",
    description: `List health checks (HTTP, TCP, ping or SNMP probes run from sites) with their current health. Filter by health, mode, site or resource. Docs: ${DOCS.healthChecks}`,
    kind: "read",
    op: "GET /org/{orgId}/health-checks"
});

const createHealthCheck = operationTool({
    name: "create_health_check",
    title: "Create health check",
    description: `Monitor an endpoint from a site: hcMode http (with hcPath, hcMethod, expected hcStatus), tcp or ping, against hcHostname:hcPort, every hcInterval seconds. Pair it with an alert rule to get notified. Health checks on public resource targets are set on the target instead (add_target / update_target). Docs: ${DOCS.healthChecks}`,
    kind: "write",
    op: "PUT /org/{orgId}/health-check"
});

const updateHealthCheck = operationTool({
    name: "update_health_check",
    title: "Update health check",
    description:
        "Change a health check's target, mode, interval, thresholds or enabled state.",
    kind: "write",
    idempotent: true,
    op: "POST /org/{orgId}/health-check/{healthCheckId}"
});

const deleteHealthCheck = operationTool({
    name: "delete_health_check",
    title: "Delete health check",
    description: "Delete a health check.",
    kind: "destructive",
    op: "DELETE /org/{orgId}/health-check/{healthCheckId}"
});

const listAlertRules = operationTool({
    name: "list_alert_rules",
    title: "List alert rules",
    description: `List alert rules: which events (site offline/online, resource unhealthy/degraded, health check changes, AI budget exceeded) notify whom (users, roles, emails, webhooks). Docs: ${DOCS.alertRules}`,
    kind: "read",
    op: "GET /org/{orgId}/alert-rules"
});

const createAlertRule = operationTool({
    name: "create_alert_rule",
    title: "Create alert rule",
    description: `Get notified about an event type, for chosen sites/resources/health checks (or all of them, or by label), by email to users, roles or addresses, or by webhook. cooldownSeconds limits repeats. Docs: ${DOCS.alertRules}`,
    kind: "write",
    op: "PUT /org/{orgId}/alert-rule"
});

const updateAlertRule = operationTool({
    name: "update_alert_rule",
    title: "Update alert rule",
    description:
        "Change an alert rule's event, scope, recipients or enabled state.",
    kind: "write",
    idempotent: true,
    op: "POST /org/{orgId}/alert-rule/{alertRuleId}"
});

const deleteAlertRule = operationTool({
    name: "delete_alert_rule",
    title: "Delete alert rule",
    description: "Delete an alert rule.",
    kind: "destructive",
    op: "DELETE /org/{orgId}/alert-rule/{alertRuleId}"
});

// --- labels ----------------------------------------------------------------------------

const listLabels = operationTool({
    name: "list_labels",
    title: "List labels",
    description: `List labels: tags for sites, resources and clients, used to filter lists and to scope alert rules. Docs: ${DOCS.labels}`,
    kind: "read",
    op: "GET /org/{orgId}/labels"
});

const createLabel = operationTool({
    name: "create_label",
    title: "Create label",
    description: "Create a label with a name and color.",
    kind: "write",
    op: "POST /org/{orgId}/labels"
});

const attachLabel = operationTool({
    name: "attach_label",
    title: "Attach label",
    description:
        "Put a label on a site, public resource, private resource or client (pass one of their IDs).",
    kind: "write",
    idempotent: true,
    op: "PUT /org/{orgId}/label/{labelId}/attach"
});

const detachLabel = operationTool({
    name: "detach_label",
    title: "Detach label",
    description:
        "Take a label off a site, public resource, private resource or client.",
    kind: "write",
    idempotent: true,
    op: "PUT /org/{orgId}/label/{labelId}/detach"
});

const deleteLabel = operationTool({
    name: "delete_label",
    title: "Delete label",
    description: "Delete a label everywhere it is used.",
    kind: "destructive",
    op: "DELETE /org/{orgId}/label/{labelId}"
});

// --- redirects -----------------------------------------------------------------------------

const listRedirects = operationTool({
    name: "list_redirects",
    title: "List redirects",
    description: `List redirects: rules that send requests for a host/path on your domains to another URL. Docs: ${DOCS.redirects}`,
    kind: "read",
    op: "GET /org/{orgId}/redirects"
});

const createRedirect = operationTool({
    name: "create_redirect",
    title: "Create redirect",
    description: `Redirect requests on a domain/subdomain (or on a public resource, by path) to destinationHost, optionally matching and rewriting the path. permanent picks 301 over 302. Docs: ${DOCS.redirects}`,
    kind: "write",
    op: "PUT /org/{orgId}/redirect"
});

const updateRedirect = operationTool({
    name: "update_redirect",
    title: "Update redirect",
    description: "Change a redirect.",
    kind: "write",
    idempotent: true,
    op: "POST /org/{orgId}/redirects/{redirectId}"
});

const deleteRedirect = operationTool({
    name: "delete_redirect",
    title: "Delete redirect",
    description: "Delete a redirect.",
    kind: "destructive",
    op: "DELETE /org/{orgId}/redirects/{redirectId}"
});

// --- DNS filtering --------------------------------------------------------------------------

const listDnsCategories = operationTool({
    name: "list_dns_block_categories",
    title: "List DNS blocking categories",
    description: `List the built-in DNS blocking categories (ads, malware, adult, gambling...) and which ones the organization can use. Docs: ${DOCS.dnsFiltering}`,
    kind: "read",
    op: "GET /org/{orgId}/dns-block-categories"
});

const getRoleDnsBlocking = operationTool({
    name: "get_role_dns_blocking",
    title: "Get a role's DNS filtering",
    description:
        "Get the DNS filtering applied to the devices of a role's members.",
    kind: "read",
    op: "GET /role/{roleId}/dns-blocking"
});

const setRoleDnsBlocking = operationTool({
    name: "set_role_dns_blocking",
    title: "Set a role's DNS filtering",
    description: `Turn DNS filtering on or off for a role's members' devices, with the built-in categories and custom lists to apply (replaces the current settings). Docs: ${DOCS.dnsFiltering}`,
    kind: "write",
    idempotent: true,
    op: "POST /role/{roleId}/dns-blocking"
});

const listDnsLists = operationTool({
    name: "list_dns_lists",
    title: "List custom DNS lists",
    description: `List the organization's custom block and allow lists of domains. Docs: ${DOCS.dnsLists}`,
    kind: "read",
    op: "GET /org/{orgId}/dns-block-lists"
});

const createDnsList = operationTool({
    name: "create_dns_list",
    title: "Create custom DNS list",
    description: `Create a block or allow list (listType can't change later) from domains (one per line) or from a published list URL (sourceUrl, refreshed daily). Apply it to roles with set_role_dns_blocking. Docs: ${DOCS.dnsLists}`,
    kind: "write",
    op: "PUT /org/{orgId}/dns-block-list"
});

const getDnsList = operationTool({
    name: "get_dns_list",
    title: "Get custom DNS list",
    description: `Get a custom DNS list with its domains, source URL and when it was last fetched. Docs: ${DOCS.dnsLists}`,
    kind: "read",
    op: "GET /org/{orgId}/dns-block-list/{listId}"
});

const updateDnsList = operationTool({
    name: "update_dns_list",
    title: "Update custom DNS list",
    description: `Change a custom DNS list: name, description, its domains (one per line, replaces them; only on lists without a sourceUrl), its sourceUrl (only on lists fetched from a URL) or whether blocked users see the block page. Docs: ${DOCS.dnsLists}`,
    kind: "write",
    idempotent: true,
    op: "POST /org/{orgId}/dns-block-list/{listId}"
});

const refreshDnsList = operationTool({
    name: "refresh_dns_list",
    title: "Refresh custom DNS list now",
    description:
        "Fetch a custom DNS list from its sourceUrl now instead of waiting for the daily refresh.",
    kind: "write",
    op: "POST /org/{orgId}/dns-block-list/{listId}/refresh"
});

const getDnsBlockPage = operationTool({
    name: "get_dns_block_page",
    title: "Get DNS block page",
    description: `Get the wording of the page users see when they open a blocked site. Docs: ${DOCS.dnsFiltering}`,
    kind: "read",
    op: "GET /org/{orgId}/dns-block-page"
});

const setDnsBlockPage = operationTool({
    name: "set_dns_block_page",
    title: "Set DNS block page wording",
    description: `Set the title, message and contact line of the page users see when they open a blocked site. Text may use {{domain}} and {{orgName}}; null or empty uses the default. Docs: ${DOCS.dnsFiltering}`,
    kind: "write",
    idempotent: true,
    op: "POST /org/{orgId}/dns-block-page"
});

const deleteDnsList = operationTool({
    name: "delete_dns_list",
    title: "Delete custom DNS list",
    description: "Delete a custom DNS list.",
    kind: "destructive",
    op: "DELETE /org/{orgId}/dns-block-list/{listId}"
});

// --- event streaming, remote nodes, client settings ------------------------------------------

const listStreamingDestinations = operationTool({
    name: "list_event_streaming_destinations",
    title: "List event streaming destinations",
    description: `List where logs are streamed (HTTP webhooks, S3...) and which log types each receives. Docs: ${DOCS.streaming}`,
    kind: "read",
    op: "GET /org/{orgId}/event-streaming-destinations"
});

const createStreamingDestination = operationTool({
    name: "create_event_streaming_destination",
    title: "Create event streaming destination",
    description: `Stream logs to a SIEM or collector: type and its config (JSON string), and which logs to send (request, access, action, connection, AI session, AI governance, DNS, SSH). Docs: ${DOCS.streaming}`,
    kind: "write",
    op: "PUT /org/{orgId}/event-streaming-destination"
});

const updateStreamingDestination = operationTool({
    name: "update_event_streaming_destination",
    title: "Update event streaming destination",
    description: `Change a log streaming destination: its config (JSON string), whether it is enabled, and which logs it receives. Only the fields you pass change. Docs: ${DOCS.streaming}`,
    kind: "write",
    idempotent: true,
    op: "POST /org/{orgId}/event-streaming-destination/{destinationId}"
});

const testStreamingDestination = operationTool({
    name: "test_event_streaming_destination",
    title: "Test event streaming destination",
    description: `Send a test event to a destination config (type and config JSON, as for create) without saving it. The result says whether the destination accepted it. Use it before creating one, or to debug one that stopped receiving logs. Docs: ${DOCS.streaming}`,
    kind: "read",
    op: "POST /org/{orgId}/event-streaming-destinations/test"
});

const deleteStreamingDestination = operationTool({
    name: "delete_event_streaming_destination",
    title: "Delete event streaming destination",
    description: "Stop streaming logs to a destination and delete it.",
    kind: "destructive",
    op: "DELETE /org/{orgId}/event-streaming-destination/{destinationId}"
});

const listRemoteExitNodes = operationTool({
    name: "list_remote_exit_nodes",
    title: "List remote nodes",
    description: `List the organization's remote nodes: Pangolin nodes you run yourself that sites and clients connect through. Docs: ${DOCS.remoteNodes}`,
    kind: "read",
    op: "GET /org/{orgId}/remote-exit-nodes"
});

const remoteNodeConfig = (
    ctx: ToolContext,
    remoteExitNodeId: string,
    secret: string
) =>
    [
        "managed:",
        `  id: "${remoteExitNodeId}"`,
        `  secret: "${secret}"`,
        ...(build !== "saas" ? [`  endpoint: "${ctx.dashboardUrl}"`] : [])
    ].join("\n");

const createRemoteExitNode = defineTool({
    name: "create_remote_exit_node",
    title: "Create remote node",
    description: `Create a remote node: a Pangolin node you run on your own server that sites and clients connect through instead of the Pangolin Cloud nodes. Returns its ID, its secret (shown once) and the "managed" block for the node's config.yml; install the node as the docs describe and it connects with these. To add a node that already exists in another organization, pass its remoteExitNodeId and secret. Docs: ${DOCS.remoteNodes}`,
    kind: "write",
    operations: [
        "GET /org/{orgId}/pick-remote-exit-node-defaults",
        "PUT /org/{orgId}/remote-exit-node"
    ],
    input: () =>
        z.object({
            orgId: z.string(),
            remoteExitNodeId: z
                .string()
                .length(15)
                .optional()
                .describe("Only to add an existing node."),
            secret: z
                .string()
                .length(48)
                .optional()
                .describe("Only to add an existing node.")
        }),
    run: async ({ orgId, remoteExitNodeId, secret }, ctx) => {
        let id = remoteExitNodeId;
        let key = secret;
        if (!id || !key) {
            if (id || key) {
                throw new Error(
                    "Pass both remoteExitNodeId and secret, or neither for a new node"
                );
            }
            const defaults: any = await ctx.api.call(
                "GET /org/{orgId}/pick-remote-exit-node-defaults",
                { params: { orgId } }
            );
            id = defaults.remoteExitNodeId as string;
            key = defaults.secret as string;
        }
        const created = await ctx.api.call(
            "PUT /org/{orgId}/remote-exit-node",
            { params: { orgId }, body: { remoteExitNodeId: id, secret: key } }
        );
        return {
            remoteExitNode: created,
            remoteExitNodeId: id,
            secret: key,
            configYaml: remoteNodeConfig(ctx, id!, key!),
            note: "The secret is shown only now.",
            docs: DOCS.remoteNodes
        };
    }
});

const getRemoteExitNode = operationTool({
    name: "get_remote_exit_node",
    title: "Get remote node",
    description:
        "Get a remote node: its address, version, whether it is online, and its traffic.",
    kind: "read",
    op: "GET /org/{orgId}/remote-exit-node/{remoteExitNodeId}"
});

const deleteRemoteExitNode = operationTool({
    name: "delete_remote_exit_node",
    title: "Remove remote node",
    description:
        "Remove a remote node from the organization. Sites and clients using it move to other nodes. The node stays in any other organizations. Confirm with the user first.",
    kind: "destructive",
    op: "DELETE /org/{orgId}/remote-exit-node/{remoteExitNodeId}"
});

const regenerateRemoteExitNodeSecret = defineTool({
    name: "regenerate_remote_exit_node_secret",
    title: "Regenerate remote node secret",
    description:
        "Give a remote node a new secret, e.g. after it leaked. By default the node is disconnected and must be restarted with the new secret (returned once, with the config block); disconnect=false lets it stay connected until it next reconnects.",
    kind: "destructive",
    operations: [
        "GET /org/{orgId}/pick-remote-exit-node-defaults",
        "PUT /re-key/{orgId}/regenerate-remote-exit-node-secret"
    ],
    input: () =>
        z.object({
            orgId: z.string(),
            remoteExitNodeId: z.string().length(15),
            disconnect: z.boolean().optional()
        }),
    run: async ({ orgId, remoteExitNodeId, disconnect }, ctx) => {
        const defaults: any = await ctx.api.call(
            "GET /org/{orgId}/pick-remote-exit-node-defaults",
            { params: { orgId } }
        );
        const secret = defaults.secret as string;
        await ctx.api.call(
            "PUT /re-key/{orgId}/regenerate-remote-exit-node-secret",
            {
                params: { orgId },
                body: {
                    remoteExitNodeId,
                    secret,
                    disconnect: disconnect ?? true
                }
            }
        );
        return {
            remoteExitNodeId,
            secret,
            configYaml: remoteNodeConfig(ctx, remoteExitNodeId, secret),
            note: "The secret is shown only now. Put it in the node's config.yml and restart the node."
        };
    }
});

const getRoleClientSettings = operationTool({
    name: "get_role_client_settings",
    title: "Get a role's managed client settings",
    description: `Get the device settings pushed to a role's members (DNS, MTU, exit node, local routes). Docs: ${DOCS.clientSettings}`,
    kind: "read",
    op: "GET /role/{roleId}/client-settings"
});

const setRoleClientSettings = operationTool({
    name: "set_role_client_settings",
    title: "Set a role's managed client settings",
    description: `Manage the Pangolin app settings of a role's members from the server: DNS override and servers, tunnel DNS, MTU, a forced exit node (all traffic through a site), match domains, local route preference. Docs: ${DOCS.clientSettings}`,
    kind: "write",
    idempotent: true,
    op: "POST /role/{roleId}/client-settings"
});

export const monitoringTools: AnyTool[] = [
    listHealthChecks,
    createHealthCheck,
    updateHealthCheck,
    deleteHealthCheck,
    listAlertRules,
    createAlertRule,
    updateAlertRule,
    deleteAlertRule,
    listLabels,
    createLabel,
    attachLabel,
    detachLabel,
    deleteLabel,
    listRedirects,
    createRedirect,
    updateRedirect,
    deleteRedirect,
    listDnsCategories,
    getRoleDnsBlocking,
    setRoleDnsBlocking,
    listDnsLists,
    getDnsList,
    createDnsList,
    updateDnsList,
    refreshDnsList,
    deleteDnsList,
    getDnsBlockPage,
    setDnsBlockPage,
    listStreamingDestinations,
    createStreamingDestination,
    updateStreamingDestination,
    testStreamingDestination,
    deleteStreamingDestination,
    listRemoteExitNodes,
    createRemoteExitNode,
    getRemoteExitNode,
    deleteRemoteExitNode,
    regenerateRemoteExitNodeSecret,
    getRoleClientSettings,
    setRoleClientSettings
];
