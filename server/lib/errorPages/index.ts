import { STATUS_CODES } from "node:http";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import { build } from "@server/build";
import { connectionTemplate } from "./connectionTemplate";
import { pangolinLogo } from "./pangolinLogo";

// Errors Traefik produces itself in front of a resource: a stalled client
// request (408), and an upstream it could not reach, had no healthy target
// for, or that timed out (502-504).
export const ERROR_PAGE_STATUS_RANGES = ["408", "502-504"] as const;

const DESCRIPTIONS: Record<number, string> = {
    403: "Access is forbidden to the requested page",
    404: "The server can not find the requested page",
    500: "The server met an unexpected condition",
    502: "The server received an invalid response from the upstream server",
    503: "The server is temporarily overloaded or down",
    504: "The gateway has timed out"
};

export function errorDescription(code: number): string {
    return DESCRIPTIONS[code] ?? "";
}

export type ErrorPageBranding = {
    appName: string;
    logoHtml: string;
    // null hides the footer line
    poweredByHtml: string | null;
    styleHtml: string;
    supportHtml: string;
    // origins added to the page's img-src, for logos given as URLs
    imgSources: string[];
};

export type RenderErrorPageOptions = {
    // shown in the page's details list when known
    host?: string;
    path?: string;
    clientIp?: string;
    // ISO 3166-1 alpha-2, from the GeoIP lookup
    countryCode?: string;
    // defaults to this server's build
    build?: typeof build;
    branding?: ErrorPageBranding | null;
};

// Footer line. Pangolin runs the service only on the SaaS build; self-hosted
// builds credit Pangolin the way the resource auth pages do (PoweredByPangolin).
function attributionFor(pageBuild: typeof build): string {
    return pageBuild === "saas"
        ? 'Service provided by <a href="https://pangolin.net" target="_blank" rel="noopener noreferrer">pangolin.net</a>'
        : 'Powered by <a href="https://pangolin.net" target="_blank" rel="noopener noreferrer">Pangolin</a>';
}

export function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

const MAX_PATH_LENGTH = 200;

// The query string is left out: it can carry tokens, and the page invites
// visitors to copy these values into support requests.
function displayPath(path: string | undefined): string | undefined {
    const withoutQuery = path?.split("?")[0]?.trim();
    if (!withoutQuery || !withoutQuery.startsWith("/")) {
        return undefined;
    }
    return withoutQuery.length > MAX_PATH_LENGTH
        ? `${withoutQuery.slice(0, MAX_PATH_LENGTH)}…`
        : withoutQuery;
}

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

function countryName(code: string | undefined): string | undefined {
    if (!code || !/^[A-Za-z]{2}$/.test(code)) {
        return undefined;
    }
    const upper = code.toUpperCase();
    try {
        const name = regionNames.of(upper);
        return name && name !== upper ? `${name} (${upper})` : upper;
    } catch {
        return upper;
    }
}

export function isRenderableErrorCode(code: number): boolean {
    return Number.isInteger(code) && code >= 400 && code <= 599;
}

export function renderErrorPage(
    code: number,
    options: RenderErrorPageOptions = {}
): string {
    const message = STATUS_CODES[code] ?? "Error";
    const description = errorDescription(code);
    const requestRows = [
        ["Host", options.host],
        ["Path", displayPath(options.path)],
        ["IP", options.clientIp],
        ["Country", countryName(options.countryCode)]
    ]
        .filter(([, value]) => value)
        .map(
            ([label, value]) =>
                `<div><dt>${label}</dt><dd><code>${escapeHtml(value!)}</code></dd></div>`
        )
        .join("\n      ");

    const branding = options.branding;

    const values: Record<string, string> = {
        "{{code}}": String(code),
        "{{message}}": escapeHtml(message),
        "{{description}}": escapeHtml(description),
        "{{requestRows}}": requestRows,
        "{{attribution}}": branding
            ? (branding.poweredByHtml ?? "")
            : attributionFor(options.build ?? build),
        "{{logo}}": branding ? branding.logoHtml : pangolinLogo,
        "{{htmlAttrs}}":
            branding && branding.appName !== "Pangolin"
                ? ` data-app-name="${escapeHtml(branding.appName)}"`
                : "",
        "{{brandStyle}}": branding?.styleHtml ?? "",
        "{{support}}": branding?.supportHtml ?? ""
    };

    // a single pass, so a value can never be re-read as a placeholder
    return connectionTemplate.replace(
        /\{\{(code|message|description|requestRows|attribution|logo|htmlAttrs|brandStyle|support)\}\}/g,
        (token) => values[token]
    );
}

export type EncodedErrorPage = {
    body: Buffer;
    // undefined when the page is sent uncompressed
    contentEncoding?: "br" | "gzip";
};

export function encodeErrorPage(
    html: string,
    acceptEncoding: string | undefined
): EncodedErrorPage {
    const accepted = (acceptEncoding ?? "")
        .toLowerCase()
        .split(",")
        .map((part) => part.trim().split(";")[0]);

    if (accepted.includes("br")) {
        return {
            body: brotliCompressSync(html, {
                params: {
                    [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
                    [zlibConstants.BROTLI_PARAM_SIZE_HINT]: html.length
                }
            }),
            contentEncoding: "br"
        };
    }

    if (accepted.includes("gzip")) {
        return { body: gzipSync(html), contentEncoding: "gzip" };
    }

    return { body: Buffer.from(html) };
}

export function errorPageCsp(branding?: ErrorPageBranding | null): string {
    return [
        "default-src 'none'",
        "style-src 'unsafe-inline'",
        "script-src 'unsafe-inline'",
        ["img-src data:", ...(branding?.imgSources ?? [])].join(" "),
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'"
    ].join("; ");
}
