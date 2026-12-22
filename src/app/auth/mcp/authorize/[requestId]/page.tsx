import { verifySession } from "@app/lib/auth/verifySession";
import { redirect } from "next/navigation";
import { internal } from "@app/lib/api";
import { authCookieHeader } from "@app/lib/api/cookies";
import { getUserDisplayName } from "@app/lib/getUserDisplayName";
import type { AxiosResponse } from "axios";
import type { Metadata } from "next";
import type { GetMcpAuthorizationRequestResponse } from "@server/routers/mcpOAuth";
import McpAuthorizeForm from "@app/components/McpAuthorizeForm";

export const metadata: Metadata = {
    title: "Connect MCP Client"
};

export const dynamic = "force-dynamic";

type Props = {
    params: Promise<{ requestId: string }>;
};

/**
 * Consent page for MCP OAuth: an MCP client's authorize request lands here.
 * Signing in uses the normal login page (password, passkeys, 2FA, IdPs),
 * which sends the user back here afterwards.
 */
export default async function McpAuthorizePage({ params }: Props) {
    const { requestId } = await params;
    const pagePath = `/auth/mcp/authorize/${encodeURIComponent(requestId)}`;

    const user = await verifySession();
    if (!user) {
        redirect(`/auth/login?redirect=${encodeURIComponent(pagePath)}`);
    }

    // null when the request is unknown, expired or already used
    let request: GetMcpAuthorizationRequestResponse | null = null;
    try {
        const res = await internal.get<
            AxiosResponse<GetMcpAuthorizationRequestResponse>
        >(
            `/mcp-oauth/request/${encodeURIComponent(requestId)}`,
            await authCookieHeader()
        );
        request = res.data.data;
    } catch {
        request = null;
    }

    return (
        <McpAuthorizeForm
            requestId={requestId}
            request={request}
            pagePath={pagePath}
            userLabel={
                getUserDisplayName({
                    name: user.name,
                    username: user.username
                }) ||
                user.email ||
                ""
            }
        />
    );
}
