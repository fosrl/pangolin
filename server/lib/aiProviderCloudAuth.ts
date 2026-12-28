import { createHash, createHmac, createSign } from "node:crypto";
import type { AiProviderAuthType } from "@server/lib/aiProviderDefaults";

// Request auth for providers whose credential can't be sent as a static
// header: AWS SigV4 (Bedrock) and Google service accounts (Vertex AI).

export type CloudAuthRequest = {
    method: string;
    url: string;
    // Mutated in place: the auth headers are added here.
    headers: Record<string, string>;
    body: string;
};

export type AwsSigV4Credential = {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken?: string;
    region?: string;
};

export type GoogleServiceAccountCredential = {
    clientEmail: string;
    privateKey: string;
    projectId: string | null;
    tokenUri: string;
};

export const GOOGLE_DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
export const GOOGLE_CLOUD_PLATFORM_SCOPE =
    "https://www.googleapis.com/auth/cloud-platform";
const BEDROCK_SERVICE = "bedrock";
// Refresh Google tokens this long before they expire.
const GOOGLE_TOKEN_EXPIRY_MARGIN_MS = 60_000;

export function isCloudAuthType(authType: AiProviderAuthType): boolean {
    return authType === "aws-sigv4" || authType === "google-service-account";
}

/**
 * Adds auth headers for cloud auth types to an upstream request. Must run
 * last, after every other header and the final body are set, since SigV4
 * signs both. `credential` is the provider's decrypted apiKey.
 */
export async function applyAiProviderCloudAuth(
    authType: AiProviderAuthType,
    credential: string,
    request: CloudAuthRequest
): Promise<void> {
    if (authType === "aws-sigv4") {
        const cred = parseAwsSigV4Credential(credential);
        if (!cred) {
            throw new Error(
                "Invalid AWS SigV4 credential: expected JSON with accessKeyId and secretAccessKey"
            );
        }
        const region = cred.region || bedrockRegionFromUrl(request.url);
        if (!region) {
            throw new Error(
                "AWS SigV4: no region in the credential and none could be read from the upstream URL"
            );
        }
        applyAwsSigV4(request, {
            accessKeyId: cred.accessKeyId,
            secretAccessKey: cred.secretAccessKey,
            sessionToken: cred.sessionToken,
            region,
            service: BEDROCK_SERVICE
        });
        return;
    }
    if (authType === "google-service-account") {
        const cred = parseGoogleServiceAccountCredential(credential);
        if (!cred) {
            throw new Error(
                "Invalid Google service account credential: expected a service account JSON key with client_email and private_key"
            );
        }
        const token = await getGoogleAccessToken(cred);
        deleteHeaders(request.headers, (name) => name === "authorization");
        request.headers["Authorization"] = `Bearer ${token}`;
        return;
    }
    throw new Error(`Unsupported cloud auth type: ${authType}`);
}

// ---------------------------------------------------------------------------
// Credential parsing

function parseJsonObject(raw: string): Record<string, unknown> | null {
    try {
        const value = JSON.parse(raw);
        if (value && typeof value === "object" && !Array.isArray(value)) {
            return value as Record<string, unknown>;
        }
    } catch {
        // fall through
    }
    return null;
}

function nonEmptyString(value: unknown): string | undefined {
    return typeof value === "string" && value.trim() !== ""
        ? value.trim()
        : undefined;
}

export function parseAwsSigV4Credential(
    raw: string
): AwsSigV4Credential | null {
    const obj = parseJsonObject(raw);
    if (!obj) return null;
    const accessKeyId = nonEmptyString(obj.accessKeyId);
    const secretAccessKey = nonEmptyString(obj.secretAccessKey);
    if (!accessKeyId || !secretAccessKey) return null;
    const result: AwsSigV4Credential = { accessKeyId, secretAccessKey };
    const sessionToken = nonEmptyString(obj.sessionToken);
    if (sessionToken) result.sessionToken = sessionToken;
    const region = nonEmptyString(obj.region);
    if (region) result.region = region;
    return result;
}

export function parseGoogleServiceAccountCredential(
    raw: string
): GoogleServiceAccountCredential | null {
    const obj = parseJsonObject(raw);
    if (!obj) return null;
    const clientEmail = nonEmptyString(obj.client_email);
    const privateKey =
        typeof obj.private_key === "string" &&
        obj.private_key.includes("PRIVATE KEY")
            ? obj.private_key
            : undefined;
    if (!clientEmail || !privateKey) return null;
    return {
        clientEmail,
        privateKey,
        projectId: nonEmptyString(obj.project_id) ?? null,
        tokenUri: nonEmptyString(obj.token_uri) ?? GOOGLE_DEFAULT_TOKEN_URI
    };
}

// ---------------------------------------------------------------------------
// AWS SigV4

/** Region from a Bedrock endpoint host, e.g. bedrock-runtime.us-east-1.amazonaws.com. */
export function bedrockRegionFromUrl(url: string): string | null {
    let host: string;
    try {
        host = new URL(url).hostname.toLowerCase();
    } catch {
        return null;
    }
    const match =
        /^bedrock(?:-runtime)?(?:-fips)?\.([a-z0-9-]+)\.amazonaws\.com(?:\.cn)?$/.exec(
            host
        );
    return match ? match[1] : null;
}

export type AwsSigV4Params = {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: string;
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken?: string;
    region: string;
    service: string;
    /** Add and sign x-amz-content-sha256. Default true. */
    includeContentSha256Header?: boolean;
    /** Clock override, for tests. */
    now?: Date;
};

export type AwsSigV4Result = {
    /** Headers to add to the request (Authorization included). */
    headers: Record<string, string>;
    authorization: string;
    signature: string;
    signedHeaders: string;
    canonicalRequest: string;
    stringToSign: string;
};

function sha256Hex(data: string | Buffer): string {
    return createHash("sha256").update(data).digest("hex");
}

function hmac(key: string | Buffer, data: string): Buffer {
    return createHmac("sha256", key).update(data, "utf8").digest();
}

// RFC 3986 encoding: everything but unreserved characters is percent-encoded.
function rfc3986Encode(value: string): string {
    return encodeURIComponent(value).replace(
        /[!'()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
    );
}

/**
 * SigV4 canonical URI for non-S3 services: the path as sent on the wire, with
 * each segment URI-encoded once more (so `%3A` becomes `%253A`).
 */
export function awsCanonicalUri(pathname: string): string {
    if (!pathname) return "/";
    const encoded = pathname
        .split("/")
        .map((segment) => rfc3986Encode(segment))
        .join("/");
    return encoded.startsWith("/") ? encoded : `/${encoded}`;
}

export function awsCanonicalQueryString(search: string): string {
    const params = new URLSearchParams(search);
    const pairs: [string, string][] = [];
    for (const [key, value] of params) {
        pairs.push([rfc3986Encode(key), rfc3986Encode(value)]);
    }
    pairs.sort((a, b) =>
        a[0] < b[0]
            ? -1
            : a[0] > b[0]
              ? 1
              : a[1] < b[1]
                ? -1
                : a[1] > b[1]
                  ? 1
                  : 0
    );
    return pairs.map(([k, v]) => `${k}=${v}`).join("&");
}

function findHeader(
    headers: Record<string, string>,
    lowerName: string
): string | undefined {
    for (const [name, value] of Object.entries(headers)) {
        if (name.toLowerCase() === lowerName) return value;
    }
    return undefined;
}

function deleteHeaders(
    headers: Record<string, string>,
    match: (lowerName: string) => boolean
): void {
    for (const name of Object.keys(headers)) {
        if (match(name.toLowerCase())) delete headers[name];
    }
}

function amzDate(now: Date): string {
    return now.toISOString().replace(/[:-]|\.\d{3}/g, "");
}

/**
 * Computes a SigV4 signature. Signs host (from the URL), x-amz-date,
 * x-amz-content-sha256 (unless disabled), x-amz-security-token (if a session
 * token is given) and content-type (if present in `headers`). Doesn't modify
 * `headers`; returns the headers to add.
 */
export function signAwsSigV4(params: AwsSigV4Params): AwsSigV4Result {
    const url = new URL(params.url);
    const now = params.now ?? new Date();
    const dateTime = amzDate(now);
    const date = dateTime.slice(0, 8);
    const payloadHash = sha256Hex(Buffer.from(params.body ?? "", "utf8"));

    const added: Record<string, string> = { "x-amz-date": dateTime };
    if (params.includeContentSha256Header !== false) {
        added["x-amz-content-sha256"] = payloadHash;
    }
    if (params.sessionToken) {
        added["x-amz-security-token"] = params.sessionToken;
    }

    const toSign: Record<string, string> = { host: url.host, ...added };
    const contentType = findHeader(params.headers, "content-type");
    if (contentType !== undefined) toSign["content-type"] = contentType;

    const names = Object.keys(toSign).sort();
    const canonicalHeaders = names
        .map((n) => `${n}:${toSign[n].trim().replace(/\s+/g, " ")}\n`)
        .join("");
    const signedHeaders = names.join(";");

    const canonicalRequest = [
        params.method.toUpperCase(),
        awsCanonicalUri(url.pathname),
        awsCanonicalQueryString(url.search),
        canonicalHeaders,
        signedHeaders,
        payloadHash
    ].join("\n");

    const scope = `${date}/${params.region}/${params.service}/aws4_request`;
    const stringToSign = [
        "AWS4-HMAC-SHA256",
        dateTime,
        scope,
        sha256Hex(canonicalRequest)
    ].join("\n");

    const kDate = hmac(`AWS4${params.secretAccessKey}`, date);
    const kRegion = hmac(kDate, params.region);
    const kService = hmac(kRegion, params.service);
    const kSigning = hmac(kService, "aws4_request");
    const signature = createHmac("sha256", kSigning)
        .update(stringToSign, "utf8")
        .digest("hex");

    const authorization = `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    return {
        headers: { ...added, Authorization: authorization },
        authorization,
        signature,
        signedHeaders,
        canonicalRequest,
        stringToSign
    };
}

/**
 * Signs `request` in place: removes existing authorization, host and x-amz-*
 * headers, then adds the SigV4 headers. Host isn't set; fetch derives it from
 * the URL, which is what gets signed.
 */
export function applyAwsSigV4(
    request: CloudAuthRequest,
    opts: {
        accessKeyId: string;
        secretAccessKey: string;
        sessionToken?: string;
        region: string;
        service: string;
        now?: Date;
    }
): AwsSigV4Result {
    deleteHeaders(
        request.headers,
        (name) =>
            name === "authorization" ||
            name === "host" ||
            name.startsWith("x-amz-")
    );
    const result = signAwsSigV4({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: request.body,
        ...opts
    });
    Object.assign(request.headers, result.headers);
    return result;
}

// ---------------------------------------------------------------------------
// Google service account

function base64Url(data: string | Buffer): string {
    return Buffer.from(data).toString("base64url");
}

/** The signed RS256 JWT assertion for the OAuth2 JWT bearer grant. */
export function createGoogleServiceAccountJwt(
    credential: GoogleServiceAccountCredential,
    nowSeconds: number = Math.floor(Date.now() / 1000)
): string {
    const header = { alg: "RS256", typ: "JWT" };
    const claims = {
        iss: credential.clientEmail,
        scope: GOOGLE_CLOUD_PLATFORM_SCOPE,
        aud: credential.tokenUri,
        iat: nowSeconds,
        exp: nowSeconds + 3600
    };
    const unsigned = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(claims))}`;
    let signature: Buffer;
    try {
        signature = createSign("RSA-SHA256")
            .update(unsigned)
            .sign(credential.privateKey);
    } catch {
        throw new Error(
            "Invalid Google service account credential: private_key could not be used to sign"
        );
    }
    return `${unsigned}.${base64Url(signature)}`;
}

type CachedToken = { token: string; expiresAt: number };
const googleTokenCache = new Map<string, CachedToken>();
const googleTokenInflight = new Map<string, Promise<CachedToken>>();

function googleCacheKey(credential: GoogleServiceAccountCredential): string {
    return `${credential.clientEmail}:${credential.tokenUri}:${sha256Hex(credential.privateKey)}`;
}

/** Clears cached Google access tokens. For tests. */
export function clearGoogleTokenCache(): void {
    googleTokenCache.clear();
    googleTokenInflight.clear();
}

async function mintGoogleAccessToken(
    credential: GoogleServiceAccountCredential
): Promise<CachedToken> {
    const assertion = createGoogleServiceAccountJwt(credential);
    const body = new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion
    });
    const res = await globalThis.fetch(credential.tokenUri, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString()
    });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try {
        json = JSON.parse(text);
    } catch {
        // handled below
    }
    if (!res.ok) {
        const detail =
            (json &&
                (nonEmptyString(json.error_description) ??
                    nonEmptyString(json.error))) ||
            `HTTP ${res.status}`;
        throw new Error(
            `Google service account token request failed: ${detail}`
        );
    }
    const token = json ? nonEmptyString(json.access_token) : undefined;
    if (!token) {
        throw new Error(
            "Google service account token response had no access_token"
        );
    }
    const expiresIn =
        json && typeof json.expires_in === "number" && json.expires_in > 0
            ? json.expires_in
            : 3600;
    return { token, expiresAt: Date.now() + expiresIn * 1000 };
}

/**
 * An OAuth2 access token for a service account, cached in-process until 60s
 * before it expires. Concurrent callers share one in-flight request.
 */
export async function getGoogleAccessToken(
    credential: GoogleServiceAccountCredential
): Promise<string> {
    const key = googleCacheKey(credential);
    const cached = googleTokenCache.get(key);
    if (
        cached &&
        cached.expiresAt - GOOGLE_TOKEN_EXPIRY_MARGIN_MS > Date.now()
    ) {
        return cached.token;
    }
    let inflight = googleTokenInflight.get(key);
    if (!inflight) {
        inflight = mintGoogleAccessToken(credential)
            .then((minted) => {
                googleTokenCache.set(key, minted);
                return minted;
            })
            .finally(() => {
                googleTokenInflight.delete(key);
            });
        googleTokenInflight.set(key, inflight);
    }
    return (await inflight).token;
}

// ---------------------------------------------------------------------------
// Vertex AI

/**
 * The Vertex AI project and location a provider's requests go to, for
 * building `/v1/projects/{project}/locations/{location}/publishers/...`
 * paths when the gateway translates a request into a Vertex format.
 *
 * Project and location come from a `/projects/<p>/locations/<l>` path in the
 * upstream URL if present. Otherwise the project is the service account's
 * project_id and the location comes from the host
 * (`<location>-aiplatform.googleapis.com`), defaulting to `global`.
 */
export function resolveVertexProjectLocation(
    upstreamUrl: string,
    credential: string | null
): { project: string; location: string } | null {
    let url: URL | null = null;
    try {
        url = new URL(upstreamUrl);
    } catch {
        url = null;
    }

    let project: string | null = null;
    let location: string | null = null;

    if (url) {
        const projectMatch = /\/projects\/([^/]+)/.exec(url.pathname);
        if (projectMatch) project = decodeURIComponent(projectMatch[1]);
        const locationMatch = /\/projects\/[^/]+\/locations\/([^/]+)/.exec(
            url.pathname
        );
        if (locationMatch) location = decodeURIComponent(locationMatch[1]);
    }

    if (!project && credential) {
        project =
            parseGoogleServiceAccountCredential(credential)?.projectId ?? null;
    }
    if (!project) return null;

    if (!location && url) {
        const hostMatch = /^([a-z0-9-]+)-aiplatform\.googleapis\.com$/.exec(
            url.hostname.toLowerCase()
        );
        if (hostMatch) location = hostMatch[1];
    }

    return { project, location: location ?? "global" };
}
