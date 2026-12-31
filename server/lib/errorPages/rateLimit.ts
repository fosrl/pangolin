const WINDOW_MS = 60 * 1000;
// HTML pages per window, for one client IP and for this whole process. The
// second one caps the traffic when a flood comes from many addresses.
export const MAX_PAGES_PER_IP = 60;
export const MAX_PAGES_TOTAL = 3000;

let windowStart = 0;
let total = 0;
const perIp = new Map<string, number>();

/**
 * Counts one full HTML error page and says whether it may be sent. Callers send
 * the short plain text error instead when it may not. Kept in memory so a flood
 * of errors puts no load on Redis or the database; the total also bounds how
 * many addresses are remembered.
 */
export function takeErrorPageSlot(
    clientIp: string | undefined,
    now: number = Date.now()
): boolean {
    if (now - windowStart >= WINDOW_MS) {
        windowStart = now;
        total = 0;
        perIp.clear();
    }

    const key = clientIp ?? "unknown";
    const used = perIp.get(key) ?? 0;
    if (total >= MAX_PAGES_TOTAL || used >= MAX_PAGES_PER_IP) {
        return false;
    }

    total++;
    perIp.set(key, used + 1);
    return true;
}
