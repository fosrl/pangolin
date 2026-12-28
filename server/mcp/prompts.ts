import type { GetPromptResult } from "@modelcontextprotocol/sdk/types.js";

/**
 * Ready-made workflows the user can pick in their MCP client (e.g. as slash
 * commands in Claude Code). Each is a starting message that names the steps
 * and tools; the agent fills in the details from the tools' results.
 */

type PromptArgument = { name: string; description: string; required?: boolean };

type McpPrompt = {
    name: string;
    title: string;
    description: string;
    arguments: PromptArgument[];
    render: (args: Record<string, string>) => string;
};

const orgArg: PromptArgument = {
    name: "orgId",
    description: "Organization ID (optional; the agent asks or looks it up)."
};

const inOrg = (args: Record<string, string>) =>
    args.orgId ? ` in organization "${args.orgId}"` : "";

export const MCP_PROMPTS: McpPrompt[] = [
    {
        name: "publish_web_app",
        title: "Publish a web app with sign-in",
        description:
            "Publish an internal web app on a domain behind Pangolin sign-in.",
        arguments: [
            orgArg,
            {
                name: "app",
                description:
                    "What and where it is, e.g. 'Grafana on 10.0.0.5:3000 at grafana.example.com'.",
                required: true
            }
        ],
        render: (a) =>
            `Publish this app with Pangolin${inOrg(a)}: ${a.app}.
1. get_context, then find the organization, the site that can reach the app (list_sites; if there is none, offer to create one with create_site), and the domain (list_domains).
2. Ask me which roles or users should have access if I haven't said.
3. Create it with create_http_resource (sign-in on), with the right target host, port and http/https.
4. Give me the URL and dashboard link, and tell me how to check it works.`
    },
    {
        name: "connect_network",
        title: "Connect a remote network",
        description:
            "Create a site for a network and give your team private access to hosts on it.",
        arguments: [
            orgArg,
            {
                name: "network",
                description:
                    "The network and what to reach, e.g. 'office LAN 192.168.1.0/24, the NAS at 192.168.1.10'.",
                required: true
            }
        ],
        render: (a) =>
            `Connect this network to Pangolin${inOrg(a)} so my team can reach it privately: ${a.network}.
1. get_context, then create a site with create_site and give me the install command for a machine on that network.
2. Create private resources for what should be reachable (create_private_host_resource for single hosts, create_private_cidr_resource for ranges), limiting ports where it makes sense.
3. Ask me who should have access, then grant it with grant_private_resource_access.
4. Explain how my team connects (the Pangolin client apps) and how to check the site came online (get_site).`
    },
    {
        name: "set_up_sso",
        title: "Set up single sign-on",
        description:
            "Connect Google Workspace, Microsoft Entra ID, Okta, JumpCloud or another OIDC provider.",
        arguments: [
            orgArg,
            {
                name: "provider",
                description:
                    "google, azure, okta, jumpcloud or another OIDC provider.",
                required: true
            }
        ],
        render: (a) =>
            `Set up sign-in with ${a.provider} for Pangolin${inOrg(a)}.
1. get_context to see whether this server uses organization or global identity providers, and read the setup guide with search_docs / read_docs_page.
2. Walk me through creating the OAuth app at the provider, then create the IdP with the matching tool (create_google_idp, create_azure_idp, create_okta_idp, create_jumpcloud_idp or create_oidc_idp).
3. Give me the redirect URL to register.
4. Ask how users should get in (added by hand, auto-provisioned at first sign-in with a role mapping, or directory sync) and set it up.
5. Tell me how to test it with a test link before rolling out.`
    },
    {
        name: "investigate_access",
        title: "Investigate access problems",
        description:
            "Find out why someone can't reach a resource, or who accessed it.",
        arguments: [
            orgArg,
            {
                name: "question",
                description:
                    "e.g. 'why does alice@example.com get denied on grafana since yesterday?'",
                required: true
            }
        ],
        render: (a) =>
            `Investigate this${inOrg(a)}: ${a.question}
Find the resource and the user, check the resource's access settings and rules (get_public_resource or get_private_resource), the user's roles (get_user), and the logs over the relevant time (query_request_logs, query_access_logs, query_connection_logs). Tell me what you found and what to change; don't change anything until I agree.`
    },
    {
        name: "security_review",
        title: "Review security settings",
        description:
            "Review an organization for risky exposure and weak access settings. Reads only.",
        arguments: [orgArg],
        render: (a) =>
            `Review the security of my Pangolin setup${inOrg(a)}, reading only.
Look for: public resources without sign-in or with broad ACCEPT rules, raw TCP/UDP resources, share links that never expire, roles with access to everything, users with admin who may not need it, offline or unknown sites, weak org settings (2FA not required, long sessions), and unusual denied traffic in the last 7 days of logs. Report findings by severity with the fix for each. Don't change anything.`
    }
];

export function renderPrompt(
    name: string,
    args: Record<string, string>
): GetPromptResult {
    const prompt = MCP_PROMPTS.find((p) => p.name === name);
    if (!prompt) {
        throw new Error(`Unknown prompt: ${name}`);
    }
    for (const arg of prompt.arguments) {
        if (arg.required && !args[arg.name]) {
            throw new Error(`Missing argument: ${arg.name}`);
        }
    }
    return {
        description: prompt.description,
        messages: [
            {
                role: "user",
                content: { type: "text", text: prompt.render(args) }
            }
        ]
    };
}
