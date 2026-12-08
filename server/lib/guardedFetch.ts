import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import {
    getOutboundPolicy,
    guardedLookup,
    OutboundUrlError
} from "@server/lib/outboundUrlGuard";
import { outboundHostBlockReason } from "@server/lib/outboundAddress";

type GuardedFetchInit = {
    method: string;
    headers: Record<string, string>;
    body?: string;
    skipTlsVerification?: boolean;
    signal?: AbortSignal;
};

const insecureHttpsAgent = new https.Agent({
    rejectUnauthorized: false,
    keepAlive: true
});

const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

/**
 * fetch-like request to a tenant-supplied URL that refuses blocked addresses
 * at connect time. Redirects are never followed.
 */
export function guardedFetch(
    url: string,
    init: GuardedFetchInit
): Promise<Response> {
    const parsed = new URL(url);
    // URLs are tenant-supplied: never let them reach this host, the
    // metadata service or (on SaaS) internal networks. The lookup re-checks
    // the address actually connected to, so DNS changes cannot get around it.
    const policy = getOutboundPolicy();
    const hostReason = outboundHostBlockReason(parsed.hostname, policy);
    if (hostReason) {
        return Promise.reject(
            new OutboundUrlError(`URL not allowed: ${hostReason}`)
        );
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return Promise.reject(
            new OutboundUrlError("URL must be http or https")
        );
    }
    const isHttps = parsed.protocol === "https:";
    const lib = isHttps ? https : http;
    const agent =
        isHttps && init.skipTlsVerification ? insecureHttpsAgent : undefined;

    return new Promise((resolve, reject) => {
        if (init.signal?.aborted) {
            reject(init.signal.reason ?? new Error("Request aborted"));
            return;
        }

        const req = lib.request(
            url,
            {
                method: init.method,
                headers: init.headers,
                agent,
                lookup: guardedLookup(policy)
            },
            (res) => {
                const headers = new Headers();
                for (const [key, value] of Object.entries(res.headers)) {
                    if (value === undefined) {
                        continue;
                    }
                    if (Array.isArray(value)) {
                        for (const entry of value) {
                            headers.append(key, entry);
                        }
                    } else {
                        headers.set(key, value);
                    }
                }

                const status = res.statusCode ?? 502;
                // The Response constructor throws if these statuses get a body
                let body: ReadableStream<Uint8Array> | null = null;
                if (NULL_BODY_STATUSES.has(status)) {
                    res.resume();
                } else {
                    body = Readable.toWeb(res) as ReadableStream<Uint8Array>;
                }
                try {
                    resolve(
                        new Response(body, {
                            status,
                            statusText: res.statusMessage,
                            headers
                        })
                    );
                } catch (err) {
                    res.destroy();
                    reject(err);
                }
            }
        );

        req.on("error", reject);

        if (init.signal) {
            const onAbort = () => req.destroy(init.signal!.reason);
            init.signal.addEventListener("abort", onAbort, { once: true });
            req.on("close", () =>
                init.signal!.removeEventListener("abort", onAbort)
            );
        }

        if (init.body !== undefined) {
            req.write(init.body);
        }
        req.end();
    });
}
