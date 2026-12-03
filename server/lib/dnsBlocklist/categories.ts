// The blocking categories an admin can pick for a role. The ids are what is
// stored on the role and shown in the dashboard, so they are neutral names that
// do not depend on where the lists come from.
export const DNS_BLOCK_CATEGORIES = [
    "ads",
    "fakenews",
    "gambling",
    "adult",
    "social"
] as const;

export type DnsBlockCategory = (typeof DNS_BLOCK_CATEGORIES)[number];

export function isDnsBlockCategory(value: string): value is DnsBlockCategory {
    return (DNS_BLOCK_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Whether browsers opening a domain in this category are shown the block page.
 * Ads are not: they load inside other pages, where a block page would only
 * replace a banner with an error frame, so they keep failing the lookup.
 */
export function categoryShowsBlockPage(category: DnsBlockCategory): boolean {
    return category !== "ads";
}

/**
 * Where the category domain sets come from: the Fossorial API by default, or
 * files on disk when an operator points `dns_blocklists.path` at a directory.
 */
export type BlocklistSource = {
    /** All domains in a category. */
    getCategoryDomains(
        category: DnsBlockCategory
    ): Promise<ReadonlySet<string>>;
    /**
     * How many domains a category has, for display. May be answered without
     * loading the whole list.
     */
    getCategoryCount(category: DnsBlockCategory): Promise<number>;
    /**
     * A token that changes whenever the underlying lists change. Used to
     * invalidate caches and to decide when to push new lists to clients.
     */
    getVersion(): Promise<string>;
    /** Starts background updates, if the source has any. */
    start?(): void;
};
