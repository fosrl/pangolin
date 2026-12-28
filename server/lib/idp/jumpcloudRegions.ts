// JumpCloud hosts each organization in one data center, and every data center
// has its own OAuth host. Imported by the dashboard too.
// https://jumpcloud.com/support/jumpcloud-data-centers-login-urls-and-service-endpoints

const JUMPCLOUD_OAUTH_ORIGINS = {
    us: "https://oauth.id.jumpcloud.com",
    eu: "https://oauth.id.eu.jumpcloud.com",
    in: "https://oauth.id.in.jumpcloud.com"
} as const;

export const JUMPCLOUD_REGIONS = ["us", "eu", "in"] as const;

export type JumpcloudRegion = (typeof JUMPCLOUD_REGIONS)[number];

export function jumpcloudUrls(region: JumpcloudRegion) {
    const origin = JUMPCLOUD_OAUTH_ORIGINS[region];
    return {
        authUrl: `${origin}/oauth2/auth`,
        tokenUrl: `${origin}/oauth2/token`,
        endSessionUrl: `${origin}/oauth2/sessions/logout`
    };
}

/** The region an authorize URL belongs to, or null when it isn't JumpCloud's. */
export function jumpcloudRegion(
    authUrl: string | undefined
): JumpcloudRegion | null {
    return (
        JUMPCLOUD_REGIONS.find(
            (region) => jumpcloudUrls(region).authUrl === authUrl
        ) ?? null
    );
}
