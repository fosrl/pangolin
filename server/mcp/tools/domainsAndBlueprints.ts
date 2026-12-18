import { z } from "zod";
import * as yaml from "js-yaml";
import { dashboardLink, defineTool, orgIdInput, type AnyTool } from "../tool";
import { operationTool } from "./factory";

const DOCS = {
    domains: "https://docs.pangolin.net/manage/domains",
    blueprints: "https://docs.pangolin.net/manage/blueprints",
    blueprintsCi: "https://docs.pangolin.net/manage/blueprints-ci-cd"
};

// --- domains ---------------------------------------------------------------------

const listDomains = operationTool({
    name: "list_domains",
    title: "List domains",
    description: `List the domains an organization can publish resources on, with their type (ns: Pangolin runs DNS for it; cname: you point records at Pangolin; wildcard), verification status and certificate settings. Use a domainId from here when creating public resources. Adding a new domain is done in the dashboard. Docs: ${DOCS.domains}`,
    kind: "read",
    op: "GET /org/{orgId}/domains"
});

const getDomain = operationTool({
    name: "get_domain",
    title: "Get domain",
    description: "Get one domain's type, verification status and settings.",
    kind: "read",
    op: "GET /org/{orgId}/domain/{domainId}"
});

const getDomainDnsRecords = operationTool({
    name: "get_domain_dns_records",
    title: "Get domain DNS setup",
    description:
        "Get the DNS records the user must create at their DNS provider for a domain to verify and work (NS or CNAME records). Use when a domain is unverified or resources on it don't resolve.",
    kind: "read",
    op: "GET /org/{orgId}/domain/{domainId}/dns-records"
});

const listCustomDnsRecords = operationTool({
    name: "list_custom_dns_records",
    title: "List custom DNS records",
    description:
        "List the extra DNS records (A, AAAA, CNAME, MX, NS, SRV, TXT) Pangolin's nameservers serve for a domain it hosts DNS for.",
    kind: "read",
    op: "GET /org/{orgId}/domain/{domainId}/custom-dns-records"
});

const createCustomDnsRecord = operationTool({
    name: "create_custom_dns_record",
    title: "Create custom DNS record",
    description:
        "Add a DNS record (e.g. MX for mail, TXT for verification) on a domain whose DNS Pangolin hosts. Each entry in values is served as its own record.",
    kind: "write",
    op: "PUT /org/{orgId}/domain/{domainId}/custom-dns-record"
});

const updateCustomDnsRecord = operationTool({
    name: "update_custom_dns_record",
    title: "Update custom DNS record",
    description: "Change a custom DNS record.",
    kind: "write",
    idempotent: true,
    op: "POST /org/{orgId}/domain/{domainId}/custom-dns-record/{customDnsRecordId}"
});

const deleteCustomDnsRecord = operationTool({
    name: "delete_custom_dns_record",
    title: "Delete custom DNS record",
    description: "Delete a custom DNS record.",
    kind: "destructive",
    op: "DELETE /org/{orgId}/domain/{domainId}/custom-dns-record/{customDnsRecordId}"
});

// --- blueprints --------------------------------------------------------------------

const applyBlueprint = defineTool({
    name: "apply_blueprint",
    title: "Apply blueprint",
    description: `Declare sites' public and private resources (with their targets, auth, rules, health checks...) as a YAML or JSON blueprint and apply it in one step. Resources are matched by their key in the blueprint: existing ones are updated, missing ones created. Prefer this for setting up many resources at once or for repeatable, reviewable config; use the individual tools for one-off changes. Read the format with read_docs_page("/manage/blueprints"), or look at past runs with get_blueprint. If the blueprint is invalid, the error says why. Docs: ${DOCS.blueprints}`,
    kind: "write",
    idempotent: true,
    operations: ["PUT /org/{orgId}/blueprint"],
    input: () =>
        z.object({
            orgId: orgIdInput,
            blueprint: z
                .string()
                .min(1)
                .describe(
                    'The blueprint as YAML or JSON text, e.g. "public-resources:\\n  grafana:\\n    name: Grafana\\n    mode: http\\n    full-domain: grafana.example.com\\n    targets:\\n      - site: my-site-nice-id\\n        hostname: localhost\\n        port: 3000".'
                )
        }),
    run: async ({ orgId, blueprint }, ctx) => {
        let parsed: unknown;
        try {
            parsed = yaml.load(blueprint);
        } catch (e) {
            throw new Error(`The blueprint isn't valid YAML/JSON: ${e}`);
        }
        if (!parsed || typeof parsed !== "object") {
            throw new Error("The blueprint must be a YAML or JSON object.");
        }
        await ctx.api.call("PUT /org/{orgId}/blueprint", {
            params: { orgId },
            body: {
                blueprint: Buffer.from(JSON.stringify(parsed)).toString(
                    "base64"
                )
            }
        });
        return {
            applied: true,
            next: "Check the result with list_public_resources / list_private_resources, or list_blueprints for the run history.",
            dashboard: dashboardLink(ctx, `/${orgId}/settings/blueprints`)
        };
    }
});

const listBlueprints = operationTool({
    name: "list_blueprints",
    title: "List blueprint runs",
    description:
        "List the blueprints applied to an organization (from the API, the dashboard, the CLI or container labels), newest first, with whether each succeeded.",
    kind: "read",
    op: "GET /org/{orgId}/blueprints"
});

const getBlueprint = operationTool({
    name: "get_blueprint",
    title: "Get blueprint run",
    description:
        "Get one applied blueprint: its content, source, and the result or error message.",
    kind: "read",
    op: "GET /org/{orgId}/blueprint/{blueprintId}"
});

export const domainTools: AnyTool[] = [
    listDomains,
    getDomain,
    getDomainDnsRecords,
    listCustomDnsRecords,
    createCustomDnsRecord,
    updateCustomDnsRecord,
    deleteCustomDnsRecord
];

export const blueprintTools: AnyTool[] = [
    applyBlueprint,
    listBlueprints,
    getBlueprint
];
