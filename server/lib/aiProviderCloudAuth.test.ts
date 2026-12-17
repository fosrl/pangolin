import { after, afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import {
    applyAiProviderCloudAuth,
    applyAwsSigV4,
    awsCanonicalUri,
    bedrockRegionFromUrl,
    clearGoogleTokenCache,
    createGoogleServiceAccountJwt,
    GOOGLE_CLOUD_PLATFORM_SCOPE,
    parseAwsSigV4Credential,
    parseGoogleServiceAccountCredential,
    resolveVertexProjectLocation,
    signAwsSigV4,
    type CloudAuthRequest
} from "./aiProviderCloudAuth";

const AWS_KEY = "AKIDEXAMPLE";
const AWS_SECRET = "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY";

describe("AWS SigV4", () => {
    test("matches the AWS docs IAM ListUsers test vector", () => {
        const result = signAwsSigV4({
            method: "GET",
            url: "https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08",
            headers: {
                "Content-Type":
                    "application/x-www-form-urlencoded; charset=utf-8"
            },
            body: "",
            accessKeyId: AWS_KEY,
            secretAccessKey: AWS_SECRET,
            region: "us-east-1",
            service: "iam",
            includeContentSha256Header: false,
            now: new Date("2015-08-30T12:36:00Z")
        });
        assert.equal(result.signedHeaders, "content-type;host;x-amz-date");
        assert.equal(
            result.signature,
            "5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7"
        );
        assert.equal(
            result.authorization,
            "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7"
        );
        assert.equal(result.headers["x-amz-date"], "20150830T123600Z");
    });

    test("double-encodes Bedrock model ids with a colon in the canonical URI", () => {
        const url =
            "https://bedrock-runtime.us-east-1.amazonaws.com/model/anthropic.claude-3-5-sonnet-20240620-v1%3A0/invoke";
        const result = signAwsSigV4({
            method: "POST",
            url,
            headers: { "content-type": "application/json" },
            body: '{"messages":[]}',
            accessKeyId: AWS_KEY,
            secretAccessKey: AWS_SECRET,
            region: "us-east-1",
            service: "bedrock",
            now: new Date("2024-01-02T03:04:05Z")
        });
        const lines = result.canonicalRequest.split("\n");
        assert.equal(lines[0], "POST");
        assert.equal(
            lines[1],
            "/model/anthropic.claude-3-5-sonnet-20240620-v1%253A0/invoke"
        );
        assert.equal(lines[2], "");
        assert.equal(
            result.signedHeaders,
            "content-type;host;x-amz-content-sha256;x-amz-date"
        );
        assert.match(
            result.canonicalRequest,
            /\nhost:bedrock-runtime\.us-east-1\.amazonaws\.com\n/
        );
        assert.equal(
            result.headers["x-amz-content-sha256"],
            lines[lines.length - 1]
        );
    });

    test("canonical URI encodes characters outside the unreserved set", () => {
        assert.equal(awsCanonicalUri(""), "/");
        assert.equal(awsCanonicalUri("/"), "/");
        assert.equal(awsCanonicalUri("/a b/c~d"), "/a%20b/c~d");
    });

    test("canonical query string is sorted and RFC 3986 encoded", () => {
        const result = signAwsSigV4({
            method: "GET",
            url: "https://example.amazonaws.com/?b=2&a=x%20y&a=%2A",
            headers: {},
            body: "",
            accessKeyId: AWS_KEY,
            secretAccessKey: AWS_SECRET,
            region: "us-east-1",
            service: "bedrock"
        });
        assert.equal(
            result.canonicalRequest.split("\n")[2],
            "a=%2A&a=x%20y&b=2"
        );
    });

    test("strips existing auth, host and x-amz headers before signing", () => {
        const request: CloudAuthRequest = {
            method: "POST",
            url: "https://bedrock-runtime.eu-west-1.amazonaws.com/model/m/converse",
            headers: {
                "Content-Type": "application/json",
                AUTHORIZATION: "Bearer leaked",
                "X-Amz-Date": "old",
                "x-amz-security-token": "old-token",
                Host: "evil.example.com",
                "anthropic-version": "keep"
            },
            body: "{}"
        };
        applyAwsSigV4(request, {
            accessKeyId: AWS_KEY,
            secretAccessKey: AWS_SECRET,
            region: "eu-west-1",
            service: "bedrock",
            now: new Date("2024-01-02T03:04:05Z")
        });
        assert.deepEqual(Object.keys(request.headers).sort(), [
            "Authorization",
            "Content-Type",
            "anthropic-version",
            "x-amz-content-sha256",
            "x-amz-date"
        ]);
        assert.match(
            request.headers.Authorization,
            /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20240102\/eu-west-1\/bedrock\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/
        );
    });

    test("applyAiProviderCloudAuth reads the region from the URL and signs the session token", async () => {
        const request: CloudAuthRequest = {
            method: "POST",
            url: "https://bedrock-runtime-fips.us-gov-west-1.amazonaws.com/model/m/invoke",
            headers: { "content-type": "application/json" },
            body: "{}"
        };
        await applyAiProviderCloudAuth(
            "aws-sigv4",
            JSON.stringify({
                accessKeyId: AWS_KEY,
                secretAccessKey: AWS_SECRET,
                sessionToken: "session"
            }),
            request
        );
        assert.equal(request.headers["x-amz-security-token"], "session");
        assert.match(
            request.headers.Authorization,
            /\/us-gov-west-1\/bedrock\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token,/
        );
    });

    test("credential region wins over the URL", async () => {
        const request: CloudAuthRequest = {
            method: "POST",
            url: "https://bedrock-runtime.us-east-1.amazonaws.com/model/m/invoke",
            headers: {},
            body: ""
        };
        await applyAiProviderCloudAuth(
            "aws-sigv4",
            JSON.stringify({
                accessKeyId: AWS_KEY,
                secretAccessKey: AWS_SECRET,
                region: "ap-south-1"
            }),
            request
        );
        assert.match(request.headers.Authorization, /\/ap-south-1\/bedrock\//);
    });

    test("bedrockRegionFromUrl", () => {
        assert.equal(
            bedrockRegionFromUrl(
                "https://bedrock-runtime.us-west-2.amazonaws.com"
            ),
            "us-west-2"
        );
        assert.equal(
            bedrockRegionFromUrl(
                "https://bedrock-runtime-fips.us-east-1.amazonaws.com/x"
            ),
            "us-east-1"
        );
        assert.equal(bedrockRegionFromUrl("https://proxy.example.com"), null);
        assert.equal(bedrockRegionFromUrl("not a url"), null);
    });

    test("errors on a bad credential or a missing region", async () => {
        const request = (): CloudAuthRequest => ({
            method: "POST",
            url: "https://proxy.example.com/model/m/invoke",
            headers: {},
            body: ""
        });
        await assert.rejects(
            applyAiProviderCloudAuth("aws-sigv4", "not json", request()),
            /Invalid AWS SigV4 credential/
        );
        await assert.rejects(
            applyAiProviderCloudAuth(
                "aws-sigv4",
                JSON.stringify({
                    accessKeyId: AWS_KEY,
                    secretAccessKey: AWS_SECRET
                }),
                request()
            ),
            /region/
        );
    });

    test("parseAwsSigV4Credential", () => {
        assert.deepEqual(
            parseAwsSigV4Credential(
                JSON.stringify({
                    accessKeyId: "a",
                    secretAccessKey: "b",
                    sessionToken: "",
                    region: "us-east-1"
                })
            ),
            { accessKeyId: "a", secretAccessKey: "b", region: "us-east-1" }
        );
        assert.equal(parseAwsSigV4Credential('{"accessKeyId":"a"}'), null);
        assert.equal(parseAwsSigV4Credential("[]"), null);
        assert.equal(parseAwsSigV4Credential("sk-123"), null);
    });

    test("throws for auth types that aren't cloud auth", async () => {
        await assert.rejects(
            applyAiProviderCloudAuth("none", "", {
                method: "GET",
                url: "https://example.com",
                headers: {},
                body: ""
            }),
            /Unsupported cloud auth type/
        );
    });
});

describe("Google service account", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048
    });
    const privateKeyPem = privateKey
        .export({ type: "pkcs8", format: "pem" })
        .toString();
    const serviceAccount = {
        type: "service_account",
        project_id: "my-project",
        client_email: "gw@my-project.iam.gserviceaccount.com",
        private_key: privateKeyPem
    };
    const serviceAccountJson = JSON.stringify(serviceAccount);

    const originalFetch = globalThis.fetch;
    let fetchCalls: { url: string; body: string }[] = [];

    function stubFetch(
        respond: () => Response = () =>
            Response.json({ access_token: "tok-1", expires_in: 3600 })
    ) {
        fetchCalls = [];
        globalThis.fetch = (async (
            input: string | URL | Request,
            init?: RequestInit
        ) => {
            fetchCalls.push({
                url: String(input),
                body: String(init?.body ?? "")
            });
            return respond();
        }) as typeof fetch;
    }

    afterEach(() => {
        globalThis.fetch = originalFetch;
        clearGoogleTokenCache();
    });
    after(() => {
        globalThis.fetch = originalFetch;
    });

    test("parseGoogleServiceAccountCredential", () => {
        assert.deepEqual(
            parseGoogleServiceAccountCredential(serviceAccountJson),
            {
                clientEmail: serviceAccount.client_email,
                privateKey: privateKeyPem,
                projectId: "my-project",
                tokenUri: "https://oauth2.googleapis.com/token"
            }
        );
        assert.equal(
            parseGoogleServiceAccountCredential('{"client_email":"x"}'),
            null
        );
        assert.equal(parseGoogleServiceAccountCredential("nope"), null);
    });

    test("builds an RS256 JWT with the bearer grant claims", () => {
        const cred = parseGoogleServiceAccountCredential(serviceAccountJson)!;
        const jwt = createGoogleServiceAccountJwt(cred, 1_700_000_000);
        const [header, claims, signature] = jwt.split(".");
        assert.deepEqual(
            JSON.parse(Buffer.from(header, "base64url").toString()),
            { alg: "RS256", typ: "JWT" }
        );
        assert.deepEqual(
            JSON.parse(Buffer.from(claims, "base64url").toString()),
            {
                iss: serviceAccount.client_email,
                scope: GOOGLE_CLOUD_PLATFORM_SCOPE,
                aud: "https://oauth2.googleapis.com/token",
                iat: 1_700_000_000,
                exp: 1_700_003_600
            }
        );
        const valid = createVerify("RSA-SHA256")
            .update(`${header}.${claims}`)
            .verify(publicKey, Buffer.from(signature, "base64url"));
        assert.equal(valid, true);
    });

    test("sets a bearer token minted with the JWT bearer grant", async () => {
        stubFetch();
        const request: CloudAuthRequest = {
            method: "POST",
            url: "https://us-central1-aiplatform.googleapis.com/v1/x",
            headers: { authorization: "Bearer old" },
            body: "{}"
        };
        await applyAiProviderCloudAuth(
            "google-service-account",
            serviceAccountJson,
            request
        );
        assert.deepEqual(request.headers, { Authorization: "Bearer tok-1" });
        assert.equal(fetchCalls.length, 1);
        assert.equal(fetchCalls[0].url, "https://oauth2.googleapis.com/token");
        const form = new URLSearchParams(fetchCalls[0].body);
        assert.equal(
            form.get("grant_type"),
            "urn:ietf:params:oauth:grant-type:jwt-bearer"
        );
        assert.equal(form.get("assertion")?.split(".").length, 3);
    });

    test("caches tokens and shares one in-flight mint", async () => {
        stubFetch();
        const make = (): CloudAuthRequest => ({
            method: "POST",
            url: "https://aiplatform.googleapis.com/v1/x",
            headers: {},
            body: ""
        });
        const requests = [make(), make(), make()];
        await Promise.all(
            requests.map((r) =>
                applyAiProviderCloudAuth(
                    "google-service-account",
                    serviceAccountJson,
                    r
                )
            )
        );
        const later = make();
        await applyAiProviderCloudAuth(
            "google-service-account",
            serviceAccountJson,
            later
        );
        assert.equal(fetchCalls.length, 1);
        for (const r of [...requests, later]) {
            assert.equal(r.headers.Authorization, "Bearer tok-1");
        }
    });

    test("refetches when the cached token is within 60s of expiry", async () => {
        stubFetch(() =>
            Response.json({ access_token: "short", expires_in: 30 })
        );
        const make = (): CloudAuthRequest => ({
            method: "POST",
            url: "https://aiplatform.googleapis.com/v1/x",
            headers: {},
            body: ""
        });
        await applyAiProviderCloudAuth(
            "google-service-account",
            serviceAccountJson,
            make()
        );
        await applyAiProviderCloudAuth(
            "google-service-account",
            serviceAccountJson,
            make()
        );
        assert.equal(fetchCalls.length, 2);
    });

    test("surfaces token endpoint errors and doesn't cache them", async () => {
        stubFetch(() =>
            Response.json(
                { error: "invalid_grant", error_description: "bad key" },
                { status: 400 }
            )
        );
        const make = (): CloudAuthRequest => ({
            method: "POST",
            url: "https://aiplatform.googleapis.com/v1/x",
            headers: {},
            body: ""
        });
        await assert.rejects(
            applyAiProviderCloudAuth(
                "google-service-account",
                serviceAccountJson,
                make()
            ),
            /token request failed: bad key/
        );
        await assert.rejects(
            applyAiProviderCloudAuth(
                "google-service-account",
                serviceAccountJson,
                make()
            )
        );
        assert.equal(fetchCalls.length, 2);
    });

    test("rejects a credential that isn't a service account key", async () => {
        await assert.rejects(
            applyAiProviderCloudAuth("google-service-account", "sk-123", {
                method: "POST",
                url: "https://aiplatform.googleapis.com/v1/x",
                headers: {},
                body: ""
            }),
            /Invalid Google service account credential/
        );
    });
});

describe("resolveVertexProjectLocation", () => {
    const cred = JSON.stringify({
        project_id: "cred-project",
        client_email: "a@b.iam.gserviceaccount.com",
        private_key:
            "-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----\n"
    });

    test("prefers the project and location in the URL path", () => {
        assert.deepEqual(
            resolveVertexProjectLocation(
                "https://us-central1-aiplatform.googleapis.com/v1/projects/url-project/locations/europe-west4",
                cred
            ),
            { project: "url-project", location: "europe-west4" }
        );
    });

    test("falls back to the credential project and the host location", () => {
        assert.deepEqual(
            resolveVertexProjectLocation(
                "https://us-east5-aiplatform.googleapis.com",
                cred
            ),
            { project: "cred-project", location: "us-east5" }
        );
    });

    test("uses global for the global endpoint", () => {
        assert.deepEqual(
            resolveVertexProjectLocation(
                "https://aiplatform.googleapis.com/v1",
                cred
            ),
            { project: "cred-project", location: "global" }
        );
    });

    test("returns null without a project", () => {
        assert.equal(
            resolveVertexProjectLocation(
                "https://us-central1-aiplatform.googleapis.com",
                null
            ),
            null
        );
        assert.equal(
            resolveVertexProjectLocation(
                "https://us-central1-aiplatform.googleapis.com",
                "sk-not-json"
            ),
            null
        );
    });
});
