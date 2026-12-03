import { internal } from "@app/lib/api";
import { authCookieHeader } from "@app/lib/api/cookies";
import type { OidcTestResult } from "@server/lib/idp/previewIdpLogin";
import type {
    GetIdpTestLinkResponse,
    IdpTestLinkListItem,
    ListIdpTestLinksResponse
} from "@server/routers/idp/testLinks";
import type { AxiosResponse } from "axios";

export type IdpTestPageData = {
    links: IdpTestLinkListItem[];
    /** The newest completed link's result, shown when the page opens. */
    initialView: {
        linkId: string;
        label: string | null;
        result: OidcTestResult;
    } | null;
};

/**
 * The Test tab's data, loaded server side so the page renders with it instead
 * of filling in after load. `apiBase`: `/idp/:idpId` or `/org/:orgId/idp/:idpId`.
 * A failure just means an empty list: the client still polls and refreshes.
 */
export async function loadIdpTestPageData(
    apiBase: string
): Promise<IdpTestPageData> {
    try {
        const headers = await authCookieHeader();
        const res = await internal.get<AxiosResponse<ListIdpTestLinksResponse>>(
            `${apiBase}/oidc/test-links`,
            headers
        );
        const links = res.data.data.links;

        const newestCompleted = links
            .filter((l) => l.status === "completed")
            .sort((x, y) => (y.completedAt ?? 0) - (x.completedAt ?? 0))[0];
        if (!newestCompleted) {
            return { links, initialView: null };
        }

        const linkRes = await internal.get<
            AxiosResponse<GetIdpTestLinkResponse>
        >(`${apiBase}/oidc/test-links/${newestCompleted.linkId}`, headers);
        const { label, result } = linkRes.data.data;
        return {
            links,
            initialView: result
                ? { linkId: newestCompleted.linkId, label, result }
                : null
        };
    } catch {
        return { links: [], initialView: null };
    }
}
