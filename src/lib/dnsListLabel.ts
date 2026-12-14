import type { DnsLogListRef } from "@server/routers/dnsBlocking/types";

type Translate = (key: string) => string;

const CATEGORY_KEYS: Record<string, string> = {
    ads: "dnsBlockCategoryAds",
    fakenews: "dnsBlockCategoryFakenews",
    gambling: "dnsBlockCategoryGambling",
    adult: "dnsBlockCategoryAdult",
    social: "dnsBlockCategorySocial"
};

/**
 * Display name of a list key from the DNS query log: the translated name of a
 * built-in category, the name of a custom list, or "Deleted list" for a custom
 * list that no longer exists.
 */
export function dnsListLabel(
    t: Translate,
    key: string,
    lists: DnsLogListRef[]
): string {
    const ref = lists.find((l) => l.key === key);
    if (ref?.category) {
        const translationKey = CATEGORY_KEYS[ref.category];
        return translationKey ? t(translationKey) : ref.category;
    }
    if (ref?.name) return ref.name;
    return t("dnsLogsDeletedList");
}
