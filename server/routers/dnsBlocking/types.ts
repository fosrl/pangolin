/**
 * "block" lists stop lookups; "allow" lists override every block list
 * (built-in categories included) on the devices they apply to. Fixed when the
 * list is created.
 */
export type DnsListType = "block" | "allow";

export const DNS_LIST_TYPES = ["block", "allow"] as const;

export type DnsBlockListSummary = {
    dnsBlockListId: number;
    name: string;
    description: string | null;
    listType: DnsListType;
    domainCount: number;
    // Browsers opening a domain on this list are sent to the org's block page.
    // Always false for allow lists.
    showBlockPage: boolean;
    // Set for lists fetched from a URL, whose domains can't be edited
    sourceUrl: string | null;
    lastFetchedAt: number | null;
    lastFetchError: string | null;
    // Rule lines of the source that could not be used (regexes, cosmetic rules)
    skippedLines: number;
    updatedAt: number;
};

export type DnsBlockListDetail = DnsBlockListSummary & {
    domains: string; // newline separated
};

export type ListDnsBlockListsResponse = {
    lists: DnsBlockListSummary[];
};

export type GetDnsBlockListResponse = DnsBlockListDetail;
export type RefreshDnsBlockListResponse = DnsBlockListDetail;
export type CreateDnsBlockListResponse = DnsBlockListDetail;
export type UpdateDnsBlockListResponse = DnsBlockListDetail;

export type DnsBlockCategoryInfo = {
    id: string;
    domainCount: number;
    // false for categories that need a license the org does not have
    available: boolean;
};

export type ListDnsBlockCategoriesResponse = {
    categories: DnsBlockCategoryInfo[];
    // whether the org can add its own block lists to roles
    customListsAvailable: boolean;
};

export type RoleDnsBlockingValues = {
    enabled: boolean;
    categories: string[];
    listIds: number[];
};

export type GetRoleDnsBlockingResponse = RoleDnsBlockingValues;
export type UpdateRoleDnsBlockingResponse = RoleDnsBlockingValues;

// Wording of the block page. null fields use the default text. Text may use
// the {{domain}} and {{orgName}} placeholders.
export type DnsBlockPageValues = {
    title: string | null;
    message: string | null;
    contact: string | null;
};

export type GetDnsBlockPageResponse = DnsBlockPageValues;
export type UpdateDnsBlockPageResponse = DnsBlockPageValues;

// What the public block page loads for an org.
export type LoadDnsBlockPageResponse = DnsBlockPageValues & {
    orgName: string;
};

export const DNS_BLOCK_PAGE_TITLE_MAX = 255;
export const DNS_BLOCK_PAGE_MESSAGE_MAX = 2000;
export const DNS_BLOCK_PAGE_CONTACT_MAX = 1000;

// Limits shared by the API and the dashboard.
export const DNS_BLOCK_LIST_MAX_DOMAINS = 500_000;
// Largest list text accepted, pasted or downloaded (after decompression).
export const DNS_REMOTE_LIST_MAX_BYTES = 25 * 1024 * 1024;

export type DnsQueryAction = "allowed" | "blocked";

/**
 * A list a logged query can be tagged with: a built-in category
 * (key "cat:<category>") or one of the org's custom lists
 * (key "custom:<dnsBlockListId>").
 */
export type DnsLogListRef = {
    key: string;
    /** Set for built-in categories. */
    category: string | null;
    /** Set for custom lists. */
    name: string | null;
    listType: DnsListType;
};

/** People and devices that show up in the DNS query log for a time range. */
export type DnsLogFilterAttributes = {
    /** Most queried domains first. Only filled in for the query log. */
    domains: string[];
    users: {
        id: string;
        email: string | null;
        displayName: string | null;
    }[];
    clients: { id: number; name: string }[];
    /**
     * Every list queries can be tagged with right now. Keys of deleted custom
     * lists can still appear on older rows without a match here.
     */
    lists: DnsLogListRef[];
};

export type DnsAnalyticsResponse = {
    totalQueries: number;
    blockedQueries: number;
    uniqueDomains: number;
    activeClients: number;
    topAllowedDomains: { domain: string; count: number }[];
    topBlockedDomains: { domain: string; count: number }[];
    topUsers: {
        userId: string;
        email: string | null;
        displayName: string | null;
        total: number;
        blocked: number;
    }[];
    /** Lists with the most queries on them (see DnsLogListRef). */
    topLists: { key: string; total: number; blocked: number }[];
    /** Per UTC day; day is YYYY-MM-DD. */
    timeSeries: { day: string; allowed: number; blocked: number }[];
    filterAttributes: DnsLogFilterAttributes;
};

/**
 * One reported batch entry: how many times a device looked up a domain in one
 * reporting interval (about a minute), and whether it was allowed or blocked.
 */
export type DnsQueryLogRow = {
    id: number;
    orgId: string;
    timestamp: number; // epoch seconds, first query in the batch
    domain: string;
    action: DnsQueryAction;
    count: number;
    userId: string | null;
    userEmail: string | null;
    userDisplayName: string | null;
    clientId: number | null;
    clientName: string | null;
    clientNiceId: string | null;
    /** Keys of the lists the domain was on when it was queried. */
    lists: string[];
};

export type QueryDnsQueryLogsResponse = {
    log: DnsQueryLogRow[];
    pagination: { total: number; limit: number; offset: number };
    filterAttributes: DnsLogFilterAttributes;
};
