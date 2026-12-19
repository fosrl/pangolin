import { encodeBase64 } from "@oslojs/encoding";
import * as arctic from "arctic";
import { build } from "@server/build";
import { guardedFetch } from "@server/lib/guardedFetch";

const TOKEN_REQUEST_TIMEOUT_MS = 1000 * 10;

/**
 * POST to an IdP's token endpoint. On SaaS the URL is tenant input and the
 * request carries the client secret, so it goes through guardedFetch: no
 * internal addresses and no redirects. Self-hosted installs may run their IdP
 * on a local or private address, so they are not restricted.
 */
export function postToTokenEndpoint(
    tokenUrl: string,
    headers: Record<string, string>,
    body: URLSearchParams,
    guard: boolean = build === "saas"
): Promise<Response> {
    const signal = AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS);
    if (!guard) {
        return fetch(tokenUrl, { method: "POST", headers, body, signal });
    }

    const encoded = body.toString();
    return guardedFetch(tokenUrl, {
        method: "POST",
        headers: {
            ...headers,
            "User-Agent": "pangolin",
            "Content-Length": String(Buffer.byteLength(encoded))
        },
        body: encoded,
        signal
    });
}

/**
 * arctic's validateAuthorizationCode over guardedFetch, which arctic cannot be
 * told to use. Throws the same arctic errors.
 */
export async function exchangeAuthorizationCodeGuarded({
    tokenUrl,
    clientId,
    clientSecret,
    redirectUri,
    code,
    codeVerifier,
    scope,
    reqCnf
}: {
    tokenUrl: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    code: string;
    codeVerifier: string;
    scope?: string;
    /** Binds the access token to a proof-of-possession key (Entra ID). */
    reqCnf?: string;
}): Promise<arctic.OAuth2Tokens> {
    const credentials = encodeBase64(
        new TextEncoder().encode(`${clientId}:${clientSecret}`)
    );

    let response: Response;
    try {
        response = await postToTokenEndpoint(
            tokenUrl,
            {
                "Content-Type": "application/x-www-form-urlencoded",
                Accept: "application/json",
                Authorization: `Basic ${credentials}`
            },
            new URLSearchParams({
                grant_type: "authorization_code",
                code,
                redirect_uri: redirectUri,
                code_verifier: codeVerifier,
                ...(scope ? { scope } : {}),
                ...(reqCnf ? { req_cnf: reqCnf } : {})
            }),
            true
        );
    } catch (e) {
        throw new arctic.ArcticFetchError(e);
    }

    const { status } = response;
    if (status !== 200 && status !== 400 && status !== 401) {
        await response.body?.cancel();
        throw new arctic.UnexpectedResponseError(status);
    }

    let data: unknown;
    try {
        data = await response.json();
    } catch {
        throw new arctic.UnexpectedResponseError(status);
    }
    if (typeof data !== "object" || data === null) {
        throw new arctic.UnexpectedErrorResponseBodyError(status, data);
    }
    if (status === 200) {
        return new arctic.OAuth2Tokens(data);
    }

    const error = data as Record<string, unknown>;
    if (typeof error.error !== "string") {
        throw new arctic.UnexpectedErrorResponseBodyError(status, data);
    }
    const text = (value: unknown) => (typeof value === "string" ? value : null);
    throw new arctic.OAuth2RequestError(
        error.error,
        text(error.error_description),
        text(error.error_uri),
        text(error.state)
    );
}
