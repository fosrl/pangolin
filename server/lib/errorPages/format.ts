import { STATUS_CODES } from "node:http";
import { errorDescription, escapeHtml } from "./index";

export type ErrorPageFormat = "html" | "json" | "problem" | "xml" | "text";

// In order of preference, for clients that rank several of these equally
const MEDIA_TYPES: [type: string, format: ErrorPageFormat][] = [
    ["text/html", "html"],
    ["application/json", "json"],
    ["application/problem+json", "problem"],
    ["application/xml", "xml"],
    ["text/xml", "xml"],
    ["text/plain", "text"]
];

/**
 * Picks the error page format from an Accept header: highest q first, then the
 * most specific range, then the client's own order. HTML when the header is
 * missing or names nothing we can send.
 */
export function negotiateErrorPageFormat(
    accept: string | undefined
): ErrorPageFormat {
    const ranges = (accept ?? "").split(",").map((part, order) => {
        const [range, ...params] = part
            .split(";")
            .map((piece) => piece.trim().toLowerCase());
        const q = params.find((param) => param.startsWith("q="));
        const quality = q ? Number(q.slice(2)) : 1;
        return { range, order, quality: Number.isNaN(quality) ? 0 : quality };
    });

    const candidates = MEDIA_TYPES.flatMap(([type, format]) => {
        // the most specific range that covers a type sets its quality
        const names = [type, `${type.split("/")[0]}/*`, "*/*"];
        for (const [index, name] of names.entries()) {
            const match = ranges.find(({ range }) => range === name);
            if (match) {
                return match.quality > 0
                    ? [{ ...match, format, wildcards: index }]
                    : [];
            }
        }
        return [];
    });

    // sort is stable, so ties keep the order of MEDIA_TYPES
    candidates.sort(
        (a, b) =>
            b.quality - a.quality ||
            a.wildcards - b.wildcards ||
            a.order - b.order
    );
    return candidates[0]?.format ?? "html";
}

/** Renders the error in one of the formats meant for non-browser clients. */
export function renderErrorData(
    code: number,
    format: Exclude<ErrorPageFormat, "html">
): { body: string; contentType: string } {
    const message = STATUS_CODES[code] ?? "Error";
    const description = errorDescription(code);

    switch (format) {
        case "json":
            return {
                contentType: "application/json; charset=utf-8",
                body: JSON.stringify({
                    error: true,
                    code,
                    message,
                    description
                })
            };
        case "problem":
            return {
                contentType: "application/problem+json; charset=utf-8",
                body: JSON.stringify({
                    type: "about:blank",
                    title: message,
                    status: code,
                    detail: description || undefined
                })
            };
        case "xml":
            return {
                contentType: "application/xml; charset=utf-8",
                body:
                    '<?xml version="1.0" encoding="utf-8"?>\n' +
                    `<error><code>${code}</code>` +
                    `<message>${escapeHtml(message)}</message>` +
                    `<description>${escapeHtml(description)}</description></error>\n`
            };
        case "text":
            return {
                contentType: "text/plain; charset=utf-8",
                body: `${code} ${message}${description ? `\n${description}` : ""}\n`
            };
    }
}
