import { loopbackMcpUrl } from "@server/mcp";
import { issueAssistantToken } from "@server/mcp/oauth/assistantTokens";
import { mcpLoopbackHeaders } from "@server/mcp/oauth/tokens";
import { ALL_TOOLS } from "@server/mcp/tools";
import type { ToolKind } from "@server/mcp/tool";
import { connectMcp, type McpConnection } from "./mcpClient";

/**
 * The assistant's dashboard tools: this server's own MCP endpoint, used as
 * the signed-in user (an org admin) with a token that lasts one chat request.
 * Every call goes through the integration API like any MCP client's, so
 * permissions, paid-feature checks, follow-up work and audit logs (under the
 * user's name) are the same. Null when MCP is off on this server. With
 * readOnly (ai_assistant.read_only), the connection is read-only like an
 * OAuth grant: only tools that read are offered, and the integration API
 * refuses anything but GET.
 */
export async function connectPangolinTools(
    userId: string,
    {
        readOnly = false,
        sessionId = null
    }: { readOnly?: boolean; sessionId?: string | null } = {}
): Promise<(McpConnection & { available: boolean }) | null> {
    const url = loopbackMcpUrl();
    if (!url) return null;
    const { token, revoke } = issueAssistantToken(userId, {
        readOnly,
        sessionId
    });
    const connection = await connectMcp(url, {
        clientName: "pangolin-dashboard-assistant",
        headers: {
            authorization: `Bearer ${token}`,
            ...mcpLoopbackHeaders()
        }
    });
    return {
        ...connection,
        available: Object.keys(connection.tools).length > 0,
        close: async () => {
            revoke();
            await connection.close();
        }
    };
}

const kinds = new Map<string, ToolKind>(ALL_TOOLS.map((t) => [t.name, t.kind]));

/** one of this server's own tools, which see and change the user's setup */
export function isPangolinTool(name: string): boolean {
    return kinds.has(name);
}

/** whether a tool changes something; others (docs, website) only read */
export function toolChanges(name: string): boolean {
    const kind = kinds.get(name);
    return kind !== undefined && kind !== "read";
}
