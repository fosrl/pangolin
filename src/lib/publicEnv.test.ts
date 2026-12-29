import { test } from "node:test";
import assert from "node:assert/strict";
import type { Env } from "./types/env";
import {
    resolveClientApiBaseUrl,
    sanitizeEnvForClientPayload
} from "./publicEnv";

function fullEnv(): Env {
    return {
        server: {
            nextPort: "3002",
            externalPort: "3000",
            sessionCookieName: "p_session",
            resourceAccessTokenParam: "p_at",
            resourceSessionRequestParam: "p_session_request",
            resourceAccessTokenHeadersId: "P-Access-Token-Id",
            resourceAccessTokenHeadersToken: "P-Access-Token",
            reoClientId: "reo-client",
            maxmind_db_path: "/var/geodb/city.mmdb",
            maxmind_asn_path: "/var/geodb/asn.mmdb",
            dnsListMaxDomains: 550_000
        },
        app: {
            environment: "prod",
            sandbox_mode: false,
            version: "1.24.0",
            dashboardUrl: "https://pangolin.example.com",
            notifications: {
                product_updates: true,
                new_releases: true
            },
            identityProviderMode: "org"
        },
        email: {
            emailEnabled: true
        },
        flags: {
            disableSignupWithoutInvite: false,
            disableUserCreateOrg: false,
            emailVerificationRequired: false,
            allowRawResources: false,
            disableLocalSites: false,
            disableBasicWireguardSites: false,
            hideSupporterKey: false,
            usePangolinDns: false,
            disableProductHelpBanners: false,
            disableEnterpriseFeatures: false,
            disableVirtualApiKeysUi: false,
            enableApiCreateUserSessions: false,
            disableLoginOrgNames: false,
            aiAssistantEnabled: false,
            aiAssistantApprovals: "always",
            aiAssistantSuggestions: true,
            aiAssistantReadOnly: false,
            mcpEnabled: true
        },
        branding: {
            appName: "Pangolin",
            loginPage: { subtitleText: "" },
            signupPage: { subtitleText: "" },
            resourceAuthPage: {
                showLogo: true,
                hidePoweredBy: false,
                titleText: "",
                subtitleText: ""
            }
        }
    };
}

const browserOnNextPort = {
    port: "3002",
    protocol: "https:",
    hostname: "192.168.1.10"
};
const browserOnDefaultPort = {
    port: "",
    protocol: "https:",
    hostname: "pangolin.example.com"
};

test("a proxied request loses the version, listener ports and GeoIP paths", () => {
    const out = sanitizeEnvForClientPayload(fullEnv(), "pangolin.example.com");

    assert.equal(out.app.version, "");
    assert.equal(out.server.nextPort, "");
    assert.equal(out.server.externalPort, "");
    assert.equal(out.server.maxmind_db_path, "");
    assert.equal(out.server.maxmind_asn_path, "");
});

test("a default port in the Host header does not keep the listener ports", () => {
    const out = sanitizeEnvForClientPayload(
        fullEnv(),
        "pangolin.example.com:443"
    );

    assert.equal(out.server.nextPort, "");
    assert.equal(out.server.externalPort, "");
});

test("a missing Host header fails closed", () => {
    const out = sanitizeEnvForClientPayload(fullEnv(), null);

    assert.equal(out.server.nextPort, "");
    assert.equal(out.server.externalPort, "");
});

test("arriving on the external port does not keep the listener ports", () => {
    const out = sanitizeEnvForClientPayload(fullEnv(), "localhost:3000");

    assert.equal(out.server.nextPort, "");
    assert.equal(out.server.externalPort, "");
});

test("direct access on the Next port keeps the ports but still strips version and GeoIP paths", () => {
    const out = sanitizeEnvForClientPayload(fullEnv(), "localhost:3002");

    assert.equal(out.server.nextPort, "3002");
    assert.equal(out.server.externalPort, "3000");
    assert.equal(out.app.version, "");
    assert.equal(out.server.maxmind_db_path, "");
    assert.equal(out.server.maxmind_asn_path, "");
});

test("direct access on the Next port works for an IPv6 host", () => {
    const out = sanitizeEnvForClientPayload(fullEnv(), "[::1]:3002");

    assert.equal(out.server.nextPort, "3002");
    assert.equal(out.server.externalPort, "3000");
});

test("an IPv6 host without a port does not keep the listener ports", () => {
    const out = sanitizeEnvForClientPayload(fullEnv(), "[::1]");

    assert.equal(out.server.nextPort, "");
});

test("sanitizing leaves every field a client needs unchanged", () => {
    const original = fullEnv();
    const out = sanitizeEnvForClientPayload(original, "pangolin.example.com");

    assert.deepEqual(out.email, original.email);
    assert.deepEqual(out.flags, original.flags);
    assert.deepEqual(out.branding, original.branding);
    assert.deepEqual(out.app.notifications, original.app.notifications);
    assert.equal(out.app.dashboardUrl, original.app.dashboardUrl);
    assert.equal(out.app.environment, original.app.environment);
    assert.equal(out.app.sandbox_mode, original.app.sandbox_mode);
    assert.equal(
        out.app.identityProviderMode,
        original.app.identityProviderMode
    );
    assert.equal(
        out.server.sessionCookieName,
        original.server.sessionCookieName
    );
    assert.equal(
        out.server.resourceAccessTokenParam,
        original.server.resourceAccessTokenParam
    );
    assert.equal(
        out.server.resourceSessionRequestParam,
        original.server.resourceSessionRequestParam
    );
    assert.equal(
        out.server.resourceAccessTokenHeadersId,
        original.server.resourceAccessTokenHeadersId
    );
    assert.equal(
        out.server.resourceAccessTokenHeadersToken,
        original.server.resourceAccessTokenHeadersToken
    );
    assert.equal(out.server.reoClientId, original.server.reoClientId);
});

test("sanitizing does not mutate the env it is given", () => {
    const original = fullEnv();
    sanitizeEnvForClientPayload(original, "pangolin.example.com");

    assert.deepEqual(original, fullEnv());
});

test("the full env on the Next port builds the external-port API URL", () => {
    const out = resolveClientApiBaseUrl({
        env: fullEnv(),
        windowLocation: browserOnNextPort
    });

    assert.deepEqual(out, {
        baseURL: "https://192.168.1.10:3000/api/v1",
        directAccess: true
    });
});

test("the full env behind a proxy uses the dashboard URL", () => {
    const out = resolveClientApiBaseUrl({
        env: fullEnv(),
        windowLocation: browserOnDefaultPort
    });

    assert.deepEqual(out, {
        baseURL: "https://pangolin.example.com/api/v1",
        directAccess: false
    });
});

test("an empty nextPort never takes the direct branch, even when the browser port is also empty", () => {
    const sanitized = sanitizeEnvForClientPayload(
        fullEnv(),
        "pangolin.example.com"
    );
    const out = resolveClientApiBaseUrl({
        env: sanitized,
        windowLocation: browserOnDefaultPort
    });

    assert.deepEqual(out, {
        baseURL: "https://pangolin.example.com/api/v1",
        directAccess: false
    });
});

test("a blanked nextPort does not match even if the browser is on the Next port", () => {
    const sanitized = sanitizeEnvForClientPayload(
        fullEnv(),
        "pangolin.example.com"
    );
    const out = resolveClientApiBaseUrl({
        env: sanitized,
        windowLocation: browserOnNextPort
    });

    assert.deepEqual(out, {
        baseURL: "https://pangolin.example.com/api/v1",
        directAccess: false
    });
});

test("a sanitized env from a direct request still reaches the API on the external port", () => {
    const sanitized = sanitizeEnvForClientPayload(
        fullEnv(),
        "192.168.1.10:3002"
    );
    const out = resolveClientApiBaseUrl({
        env: sanitized,
        windowLocation: browserOnNextPort
    });

    assert.deepEqual(out, {
        baseURL: "https://192.168.1.10:3000/api/v1",
        directAccess: true
    });
});
