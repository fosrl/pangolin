import { z } from "zod";
import * as yaml from "js-yaml";
import { dashboardLink, defineTool, orgIdInput, type AnyTool } from "../tool";
import { operationTool } from "./factory";

const DOCS = {
    domains: "https://docs.pangolin.net/manage/domains",
    certificates: "https://docs.pangolin.net/manage/domains",
    blueprints: "https://docs.pangolin.net/manage/blueprints",
    blueprintsCi: "https://docs.pangolin.net/manage/blueprints-ci-cd"
};

// --- domains ---------------------------------------------------------------------

const listDomains = operationTool({
    name: "list_domains",
    title: "List domains",
    description: `List the domains an organization can publish resources on, with their type (ns: Pangolin runs DNS for it; cname: you point records at Pangolin; wildcard), verification status and certificate settings. Use a domainId from here when creating public resources. Add one with add_domain. Docs: ${DOCS.domains}`,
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
    description: `Declare sites' public and private resources (with their targets, auth, rules, health checks...) as a YAML or JSON blueprint and apply it in one step. Resources are matched by their key in the blueprint: existing ones are updated, missing ones created. Prefer this for setting up many resources at once or for repeatable, reviewable config; use the individual tools for one-off changes. Read the format with read_docs_page("/manage/blueprints"), or start from real config with export_blueprint. If the blueprint is invalid, the error says why. Docs: ${DOCS.blueprints}`,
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

const addDomain = operationTool({
    name: "add_domain",
    title: "Add domain",
    description: `Add a domain the organization can publish resources on. type "ns": delegate the domain to Pangolin's nameservers, which then manage its records and certificates. type "cname": keep DNS where it is and point records at Pangolin. type "wildcard": the domain and its subdomains already resolve to this server. Pangolin Cloud takes ns and cname; Community Edition only wildcard. Returns the DNS records the user must create; the domain verifies once they exist (check with get_domain, or restart_domain_verification after fixing records). Docs: ${DOCS.domains}`,
    kind: "write",
    op: "PUT /org/{orgId}/domain",
    describe: {
        baseDomain: "The domain, e.g. example.com or apps.example.com.",
        certResolver:
            "Self-hosted: the Traefik certificate resolver to use (leave out for the default).",
        preferWildcardCert:
            "Self-hosted wildcard domains: issue one *.domain certificate instead of one per subdomain."
    }
});

const updateDomain = operationTool({
    name: "update_domain",
    title: "Update domain certificate settings",
    description:
        "Change a domain's certificate settings (self-hosted): the certificate resolver, or whether to prefer one wildcard certificate.",
    kind: "write",
    idempotent: true,
    op: "POST /org/{orgId}/domain/{domainId}"
});

const restartDomainVerification = operationTool({
    name: "restart_domain_verification",
    title: "Re-check domain verification",
    description:
        "Start a domain's DNS verification again, e.g. after the user fixed its records. Check get_domain for the result a little later.",
    kind: "write",
    op: "POST /org/{orgId}/domain/{domainId}/restart"
});

const deleteDomain = operationTool({
    name: "delete_domain",
    title: "Delete domain",
    description:
        "Delete a domain. Public resources on it stop being served. If the domain is shared with other organizations, prefer remove_domain_from_org. Confirm with the user first.",
    kind: "destructive",
    op: "DELETE /org/{orgId}/domain/{domainId}"
});

const shareDomain = operationTool({
    name: "share_domain_with_org",
    title: "Share domain with another org",
    description:
        "Let this organization use a domain another organization already verified, without verifying it again. Pass the target orgId, the domainId and the sourceOrgId that owns it. Requires a root API key, or a server admin signed in with server admin access who is admin of both organizations.",
    kind: "write",
    op: "POST /org/{orgId}/domain/{domainId}/import"
});

const removeDomainFromOrg = operationTool({
    name: "remove_domain_from_org",
    title: "Remove shared domain from org",
    description:
        "Stop this organization using a domain shared with it. The domain stays in the other organizations. Fails when this is the last organization using it (use delete_domain).",
    kind: "destructive",
    op: "POST /org/{orgId}/domain/{domainId}/unassociate"
});

// --- certificates ----------------------------------------------------------------

const getCertificateStatus = defineTool({
    name: "get_certificate_status",
    title: "Get certificate status",
    description: `Check the TLS certificates for one or more full domain names (e.g. app.example.com): status (valid, pending, failed, expired), expiry, last renewal attempt and the error when issuing failed. Falls back to a covering wildcard certificate. Use it when a resource isn't served over HTTPS or shows a certificate warning. Docs: ${DOCS.certificates}`,
    kind: "read",
    operations: ["GET /org/{orgId}/batched-certificates"],
    input: () =>
        z.object({
            orgId: orgIdInput,
            domains: z
                .array(z.string().min(1).max(255))
                .min(1)
                .max(50)
                .describe(
                    "Full domain names, e.g. the fullDomain of resources."
                )
        }),
    run: async ({ orgId, domains }, ctx) =>
        ctx.api.call("GET /org/{orgId}/batched-certificates", {
            params: { orgId },
            query: { domains }
        })
});

const restartCertificate = operationTool({
    name: "restart_certificate",
    title: "Retry certificate",
    description:
        "Retry issuing a certificate that failed or is stuck pending (certId from get_certificate_status), e.g. after fixing DNS.",
    kind: "write",
    op: "POST /org/{orgId}/certificate/{certId}/restart"
});

export const domainTools: AnyTool[] = [
    addDomain,
    updateDomain,
    restartDomainVerification,
    deleteDomain,
    shareDomain,
    removeDomainFromOrg,
    getCertificateStatus,
    restartCertificate,
    listDomains,
    getDomain,
    getDomainDnsRecords,
    listCustomDnsRecords,
    createCustomDnsRecord,
    updateCustomDnsRecord,
    deleteCustomDnsRecord
];

const exportBlueprint = defineTool({
    name: "export_blueprint",
    title: "Export blueprint",
    description: `Export a site (with its public and private resources), a public resource or a private resource as blueprint YAML. Use it to see the blueprint format from real config before writing one for apply_blueprint, to copy setup between organizations, or to keep config in version control. Docs: ${DOCS.blueprints}`,
    kind: "read",
    operations: [
        "GET /site/{siteId}/blueprint",
        "GET /public-resource/{resourceId}/blueprint",
        "GET /private-resource/{siteResourceId}/blueprint"
    ],
    input: () =>
        z.object({
            of: z.enum(["site", "public_resource", "private_resource"]),
            id: z
                .number()
                .int()
                .positive()
                .describe("The siteId, resourceId or siteResourceId.")
        }),
    run: async ({ of, id }, ctx) => {
        if (of === "site") {
            return ctx.api.call("GET /site/{siteId}/blueprint", {
                params: { siteId: id }
            });
        }
        if (of === "public_resource") {
            return ctx.api.call("GET /public-resource/{resourceId}/blueprint", {
                params: { resourceId: id }
            });
        }
        return ctx.api.call(
            "GET /private-resource/{siteResourceId}/blueprint",
            {
                params: { siteResourceId: id }
            }
        );
    }
});

export const blueprintTools: AnyTool[] = [
    exportBlueprint,
    applyBlueprint,
    listBlueprints,
    getBlueprint
];
