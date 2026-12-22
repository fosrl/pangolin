import type { Request } from "express";
import { and, eq } from "drizzle-orm";
import { apiKeyOrg, db, type ApiKeyOrg } from "@server/db";
import { isUserOrgAdmin } from "@server/mcp/oauth/adminOrgs";
import { checkMcpOrgPolicy } from "@server/mcp/oauth/orgPolicy";

/**
 * The calling API key's link to an org, as rows of `apiKeyOrg` (empty when
 * the key can't reach the org). Every integration API access check goes
 * through here.
 *
 * An MCP OAuth token (req.mcpOAuth) has no rows of its own: it acts as its
 * user, so it reaches exactly the orgs where the user is admin right now and
 * meets the org's security policies (two-factor, session length, password
 * age) as the dashboard checks them, and gets a stand-in row for those. When
 * a policy refuses it, req.mcpOrgPolicyError says why, for the 403.
 */
export async function getApiKeyOrgRows(
    req: Request,
    orgId: string
): Promise<ApiKeyOrg[]> {
    const apiKey = req.apiKey;
    if (!apiKey || !orgId) return [];

    const oauth = req.mcpOAuth;
    if (oauth) {
        if (!(await isUserOrgAdmin(oauth.userId, orgId))) return [];
        const policy = await checkMcpOrgPolicy(oauth, orgId);
        if (!policy.allowed) {
            req.mcpOrgPolicyError = policy.error;
            return [];
        }
        return [{ apiKeyId: apiKey.apiKeyId, orgId }];
    }

    return db
        .select()
        .from(apiKeyOrg)
        .where(
            and(
                eq(apiKeyOrg.apiKeyId, apiKey.apiKeyId),
                eq(apiKeyOrg.orgId, orgId)
            )
        )
        .limit(1);
}
