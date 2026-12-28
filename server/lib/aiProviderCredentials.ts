import type { AiProviderAuthType } from "@server/lib/aiProviderDefaults";

// Auth types whose apiKey column holds a JSON credential instead of a plain
// key. The JSON is encrypted like any other apiKey.
export const JSON_CREDENTIAL_AUTH_TYPES: readonly AiProviderAuthType[] = [
    "aws-sigv4",
    "google-service-account"
];

export function authTypeUsesJsonCredential(
    authType: AiProviderAuthType
): boolean {
    return JSON_CREDENTIAL_AUTH_TYPES.includes(authType);
}

function parseJsonObject(value: string): Record<string, unknown> | null {
    try {
        const parsed: unknown = JSON.parse(value);
        if (
            parsed === null ||
            typeof parsed !== "object" ||
            Array.isArray(parsed)
        ) {
            return null;
        }
        return parsed as Record<string, unknown>;
    } catch {
        return null;
    }
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0;
}

/**
 * Checks that an apiKey has the shape its auth type needs. Returns an error
 * message for a 400 response, or null when the key is valid. Plain-key auth
 * types accept any string.
 */
export function validateAiProviderCredential(
    authType: AiProviderAuthType,
    apiKey: string
): string | null {
    if (authType === "aws-sigv4") {
        const cred = parseJsonObject(apiKey);
        if (!cred) {
            return 'For aws-sigv4 auth, apiKey must be a JSON object like {"accessKeyId": "...", "secretAccessKey": "...", "sessionToken": "...", "region": "..."} (sessionToken and region are optional).';
        }
        if (!isNonEmptyString(cred.accessKeyId)) {
            return "For aws-sigv4 auth, apiKey must include a non-empty string accessKeyId.";
        }
        if (!isNonEmptyString(cred.secretAccessKey)) {
            return "For aws-sigv4 auth, apiKey must include a non-empty string secretAccessKey.";
        }
        if (
            cred.sessionToken !== undefined &&
            cred.sessionToken !== null &&
            typeof cred.sessionToken !== "string"
        ) {
            return "For aws-sigv4 auth, sessionToken must be a string when set.";
        }
        if (
            cred.region !== undefined &&
            cred.region !== null &&
            typeof cred.region !== "string"
        ) {
            return "For aws-sigv4 auth, region must be a string when set.";
        }
        return null;
    }

    if (authType === "google-service-account") {
        const cred = parseJsonObject(apiKey);
        if (!cred) {
            return "For google-service-account auth, apiKey must be a Google service-account JSON key.";
        }
        if (!isNonEmptyString(cred.client_email)) {
            return "For google-service-account auth, the service-account JSON key must include a client_email string.";
        }
        if (!isNonEmptyString(cred.private_key)) {
            return "For google-service-account auth, the service-account JSON key must include a private_key string.";
        }
        return null;
    }

    return null;
}

/**
 * What to store in apiKeyLastChars so the dashboard can identify a key without
 * revealing it. JSON credentials hold secrets in the last characters, so they
 * show a non-secret identifier instead: the last 4 characters of the AWS
 * access key ID, or the service account's client_email.
 */
export function computeApiKeyLastChars(
    authType: AiProviderAuthType,
    apiKey: string
): string | null {
    if (authTypeUsesJsonCredential(authType)) {
        const cred = parseJsonObject(apiKey);
        if (authType === "aws-sigv4" && isNonEmptyString(cred?.accessKeyId)) {
            return cred.accessKeyId.trim().slice(-4);
        }
        if (
            authType === "google-service-account" &&
            isNonEmptyString(cred?.client_email)
        ) {
            return cred.client_email.trim();
        }
        return null;
    }
    return apiKey.slice(-4);
}
