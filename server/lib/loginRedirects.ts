import { ipKeyGenerator } from "express-rate-limit";

const WINDOW_MS = 10 * 60 * 1000;
// Redirects to the login page per window, for one client IP on one resource.
// Page loads and background requests are counted apart, so an open app whose
// session expired can't use up the redirects of the person reloading it.
export const MAX_LOGIN_REDIRECTS = 60;

let windowStart = 0;
const redirects = new Map<string, number>();

export type LoginRedirectRequest = {
    method: string;
    headers?: Record<string, string>;
};

/**
 * - redirect: send the client to the login page
 * - link: too many redirects, answer with a small page linking to the login
 * - deny: answer with a plain 401
 */
export type LoginRedirectDecision = "redirect" | "link" | "deny";

/**
 * Decides whether a denied request is sent to the login page. That page is
 * expensive to render and serve, and automated clients that follow redirects
 * would otherwise load it on every request they make. Kept in memory so a
 * flood puts no load on Redis or the database.
 */
export function decideLoginRedirect(
    request: LoginRedirectRequest,
    clientIp: string | undefined,
    resourceId: number,
    now: number = Date.now()
): LoginRedirectDecision {
    const pageLoad = isPageLoad(request.headers);

    // A 302 turns a POST into a GET of the login page and drops its body, so
    // it only helps a browser submitting a form. Log shippers, webhooks and
    // API clients need to see the 401.
    if (!pageLoad && !["GET", "HEAD"].includes(request.method.toUpperCase())) {
        return "deny";
    }

    if (now - windowStart >= WINDOW_MS) {
        windowStart = now;
        redirects.clear();
    }

    const ip = clientIp ? ipKeyGenerator(clientIp) : "unknown";
    const key = `${resourceId}:${pageLoad ? "page" : "other"}:${ip}`;
    const used = redirects.get(key) ?? 0;
    if (used >= MAX_LOGIN_REDIRECTS) {
        return pageLoad ? "link" : "deny";
    }

    redirects.set(key, used + 1);
    return "redirect";
}

/** Small page for people who share an IP with whoever used up the redirects. */
export function renderLoginLinkPage(loginUrl: string): string {
    const href = loginUrl
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
    return (
        '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width">' +
        "<title>Login required</title></head>" +
        '<body style="font-family:sans-serif;text-align:center;padding:4rem 1rem">' +
        "<h1>Login required</h1>" +
        `<p><a href="${href}">Continue to login</a></p></body></html>`
    );
}

// Browsers send Sec-Fetch-Mode over HTTPS. Older ones and plain HTTP leave it
// out, but still ask for HTML when loading a page.
function isPageLoad(headers: Record<string, string> | undefined): boolean {
    let accept = "";
    for (const [name, value] of Object.entries(headers ?? {})) {
        switch (name.toLowerCase()) {
            case "sec-fetch-mode":
                return value.toLowerCase() === "navigate";
            case "accept":
                accept = value.toLowerCase();
        }
    }
    return accept.includes("text/html");
}
