export type DnsBlockListSummary = {
    dnsBlockListId: number;
    name: string;
    description: string | null;
    domainCount: number;
    // Browsers opening a domain on this list are sent to the org's block page
    showBlockPage: boolean;
    updatedAt: number;
};

export type DnsBlockListDetail = DnsBlockListSummary & {
    domains: string; // newline separated
};

export type ListDnsBlockListsResponse = {
    lists: DnsBlockListSummary[];
};

export type GetDnsBlockListResponse = DnsBlockListDetail;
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
export const DNS_BLOCK_LIST_MAX_DOMAINS = 100_000;

export type DnsQueryAction = "allowed" | "blocked";

/** People and devices that show up in the DNS query log for a time range. */
export type DnsLogFilterAttributes = {
    /** Most queried domains first. Only filled in for the query log. */
    domains: string[];
    users: { id: string; email: string | null }[];
    clients: { id: number; name: string }[];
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
        total: number;
        blocked: number;
    }[];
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
    clientId: number | null;
    clientName: string | null;
    clientNiceId: string | null;
};

export type QueryDnsQueryLogsResponse = {
    log: DnsQueryLogRow[];
    pagination: { total: number; limit: number; offset: number };
    filterAttributes: DnsLogFilterAttributes;
};
