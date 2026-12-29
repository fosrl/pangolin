import { Request, Response } from "express";
import config from "@server/lib/config";
import HttpCode from "@server/types/HttpCode";
import {
    encodeErrorPage,
    errorPageCsp,
    isRenderableErrorCode,
    renderErrorPage
} from "@server/lib/errorPages";
import {
    negotiateErrorPageFormat,
    renderErrorData
} from "@server/lib/errorPages/format";
import { takeErrorPageSlot } from "@server/lib/errorPages/rateLimit";
import { getErrorPageBranding } from "#dynamic/lib/errorPages/branding";
import { getCountryCodeForIp } from "@server/lib/geoip";

export async function serveErrorPage(req: Request, res: Response) {
    if (config.getRawConfig().flags?.disable_error_pages) {
        return res.status(HttpCode.NOT_FOUND).end();
    }

    const code = Number(req.params.code);
    if (!isRenderableErrorCode(code)) {
        return res.status(HttpCode.NOT_FOUND).end();
    }

    // helmet and cors run on every internal route; their headers are meant for
    // Pangolin's own API, not for a page shown on a customer's domain
    res.removeHeader("Strict-Transport-Security");
    res.removeHeader("Access-Control-Allow-Origin");

    res.set({
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow",
        Vary: "Accept, Accept-Encoding"
    });

    const clientIp = getClientIp(req);
    let format = negotiateErrorPageFormat(req.get("accept"));
    if (format === "html" && !takeErrorPageSlot(clientIp)) {
        format = "text";
    }

    // Traefik replaces the status of these responses with the original one
    // (502, 503, 504)
    if (format !== "html") {
        const { body, contentType } = renderErrorData(code, format);
        res.set("Content-Type", contentType);
        return res.status(code).send(body);
    }

    const branding = await getErrorPageBranding();
    const original = getOriginalRequest(req);
    const html = renderErrorPage(code, {
        host: original.host,
        path: original.path,
        clientIp,
        countryCode: clientIp ? await getCountryCodeForIp(clientIp) : undefined,
        branding
    });
    const { body, contentEncoding } = encodeErrorPage(
        html,
        req.get("accept-encoding")
    );

    res.set({
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": errorPageCsp(branding)
    });
    if (contentEncoding) {
        res.set("Content-Encoding", contentEncoding);
    }

    return res.status(code).send(body);
}

function getOriginalRequest(req: Request): { host?: string; path?: string } {
    const host = req.get("host") || undefined;

    // The catch-all passes the visitor's own query string through, so ?url=
    // only counts when it can have come from the errors middleware
    const replacedPath = req.get("x-replaced-path");
    if (replacedPath) {
        return { host, path: replacedPath };
    }

    const url = typeof req.query.url === "string" ? req.query.url : undefined;
    if (url) {
        try {
            const parsed = new URL(url);
            return { host: parsed.host || host, path: parsed.pathname };
        } catch {
            // not a URL, e.g. "{url}" from a Traefik version without it
        }
    }

    return { host };
}

function getClientIp(req: Request): string | undefined {
    const realIp = req.get("x-real-ip")?.trim();
    if (realIp) {
        return realIp;
    }
    const forwardedFor = req.get("x-forwarded-for")?.split(",")[0]?.trim();
    return forwardedFor || undefined;
}
