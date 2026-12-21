export const TABLE_PAGE_SIZE_COOKIE_PREFIX = "datatable-";
export const TABLE_PAGE_SIZE_COOKIE_SUFFIX = "-page-size";
export const MIN_TABLE_PAGE_SIZE = 1;
export const MAX_TABLE_PAGE_SIZE = 100;
const COOKIE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60; // 1 year

export const RESOURCE_TABLE_IDS = {
    PUBLIC: "proxy-resources",
    PRIVATE: "internal-resources"
} as const;

export function getTablePageSizeCookieName(tableId: string): string {
    const safeId = tableId.replace(/[^a-zA-Z0-9_-]/g, "_");
    return `${TABLE_PAGE_SIZE_COOKIE_PREFIX}${safeId}${TABLE_PAGE_SIZE_COOKIE_SUFFIX}`;
}

export function parseStoredTablePageSize(
    raw: string | undefined | null
): number | undefined {
    if (!raw) return undefined;
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return undefined;

    const parsed = Number(trimmed);
    if (
        !Number.isInteger(parsed) ||
        parsed < MIN_TABLE_PAGE_SIZE ||
        parsed > MAX_TABLE_PAGE_SIZE
    ) {
        return undefined;
    }

    return parsed;
}

/**
 * Applies a persisted table page size cookie to `searchParams` only when the
 * URL does not already specify an explicit `pageSize` query parameter.
 */
export function applyStoredPageSizeToSearchParams(
    searchParams: URLSearchParams,
    storedCookieValue: string | undefined | null
): void {
    const explicitPageSize = searchParams.get("pageSize")?.trim();
    if (explicitPageSize) {
        return;
    }

    const parsed = parseStoredTablePageSize(storedCookieValue);
    if (parsed !== undefined) {
        searchParams.set("pageSize", parsed.toString());
    }
}

export function formatTablePageSizeCookie(
    tableId: string,
    pageSize: number,
    options?: { secure?: boolean }
): string | null {
    const valid = parseStoredTablePageSize(String(pageSize));
    if (valid === undefined) return null;

    const name = getTablePageSizeCookieName(tableId);
    const secureAttr = options?.secure ? "; Secure" : "";
    return `${name}=${valid}; Path=/; Max-Age=${COOKIE_MAX_AGE_SECONDS}; SameSite=Lax${secureAttr}`;
}

export function writeTablePageSizeCookie(
    tableId: string,
    pageSize: number
): void {
    if (typeof document === "undefined") return;

    const cookieString = formatTablePageSizeCookie(tableId, pageSize, {
        secure:
            typeof window !== "undefined" &&
            window.location.protocol === "https:"
    });
    if (cookieString) {
        document.cookie = cookieString;
    }
}
