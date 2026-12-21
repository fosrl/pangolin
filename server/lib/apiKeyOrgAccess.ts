import type { Request } from "express";
import { and, eq } from "drizzle-orm";
import { apiKeyOrg, db, type ApiKeyOrg } from "@server/db";
import { isUserOrgAdmin } from "@server/mcp/oauth/adminOrgs";

/**
 * The calling API key's link to an org, as rows of `apiKeyOrg` (empty when
 * the key can't reach the org). Every integration API access check goes
 * through here.
 *
 * An MCP OAuth token (req.mcpOAuth) has no rows of its own: it acts as its
 * user, so it reaches exactly the orgs where the user is admin right now, and
 * gets a stand-in row for those.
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
