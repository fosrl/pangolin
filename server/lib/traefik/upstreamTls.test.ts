import { test } from "node:test";
import assert from "node:assert/strict";
import {
    attachUpstreamTlsTransport,
    buildUpstreamTlsTransport
} from "./upstreamTls";

const CA_PEM = "-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n";

function createConfig() {
    return {
        http: {
            services: {
                "backend-service": {
                    loadBalancer: {} as { serversTransport?: string }
                }
            },
            serversTransports: {} as Record<
                string,
                ReturnType<typeof buildUpstreamTlsTransport>
            >
        }
    };
}

test("preserves legacy insecure transport behavior", () => {
    assert.deepEqual(
        buildUpstreamTlsTransport("backend.example.com", false),
        {
            serverName: "backend.example.com",
            insecureSkipVerify: true
        },
        "TLS verification should be disabled by default"
    );
});

test("enables certificate verification", () => {
    assert.deepEqual(
        buildUpstreamTlsTransport("backend.example.com", true),
        {
            serverName: "backend.example.com",
            insecureSkipVerify: false
        },
        "TLS verification should be enabled when requested"
    );
});

test("trusts the configured upstream CA", () => {
    assert.deepEqual(
        buildUpstreamTlsTransport("backend.example.com", true, CA_PEM),
        {
            serverName: "backend.example.com",
            insecureSkipVerify: false,
            rootCAs: [CA_PEM]
        },
        "A verified upstream should trust its configured CA"
    );
});

test("supports custom CA without SNI", () => {
    assert.deepEqual(
        buildUpstreamTlsTransport(null, true, CA_PEM),
        {
            insecureSkipVerify: false,
            rootCAs: [CA_PEM]
        },
        "Custom CA verification must not require a custom SNI hostname"
    );
});

test("supports verification without custom SNI", () => {
    assert.deepEqual(
        buildUpstreamTlsTransport(null, true),
        { insecureSkipVerify: false },
        "TLS verification should be available without a custom SNI hostname"
    );
});

test("ignores stored CA when verification is disabled", () => {
    assert.deepEqual(
        buildUpstreamTlsTransport("backend.example.com", false, CA_PEM),
        {
            serverName: "backend.example.com",
            insecureSkipVerify: true
        },
        "A stored CA must not be activated while verification is disabled"
    );
});

test("attaches transports with the configured verification setting", () => {
    for (const verifyUpstreamTls of [false, true]) {
        const config = createConfig();

        attachUpstreamTlsTransport(
            config,
            "backend-service",
            "backend-transport",
            "backend.example.com",
            verifyUpstreamTls
        );

        assert.deepEqual(
            config.http.serversTransports["backend-transport"],
            {
                serverName: "backend.example.com",
                insecureSkipVerify: !verifyUpstreamTls
            },
            "The transport should use the configured verification setting"
        );

        assert.deepEqual(
            config.http.services["backend-service"].loadBalancer,
            { serversTransport: "backend-transport" },
            "The load balancer should reference the generated transport"
        );
    }
});

test("preserves default transport without SNI or verification", () => {
    const configWithoutSni = createConfig();
    attachUpstreamTlsTransport(
        configWithoutSni,
        "backend-service",
        "backend-transport",
        null,
        false,
        CA_PEM
    );
    assert.deepEqual(
        configWithoutSni,
        createConfig(),
        "No transport should be created for an unverified resource without SNI"
    );
});

test("attaches CA-only transport", () => {
    const verifiedWithoutSni = createConfig();
    attachUpstreamTlsTransport(
        verifiedWithoutSni,
        "backend-service",
        "backend-transport",
        null,
        true,
        CA_PEM
    );
    assert.deepEqual(
        verifiedWithoutSni.http.serversTransports["backend-transport"],
        { insecureSkipVerify: false, rootCAs: [CA_PEM] },
        "A CA-only transport should be generated with verification enabled"
    );
    assert.deepEqual(
        verifiedWithoutSni.http.services["backend-service"].loadBalancer,
        { serversTransport: "backend-transport" },
        "A CA-only transport must be attached to the service"
    );
});

test("trims configured SNI", () => {
    // Custom server names are optional and whitespace must not become SNI.
    assert.deepEqual(
        buildUpstreamTlsTransport("  backend.example.com  ", true, CA_PEM),
        {
            serverName: "backend.example.com",
            insecureSkipVerify: false,
            rootCAs: [CA_PEM]
        },
        "SNI should be trimmed when set"
    );
});

test("ignores empty CA values", () => {
    for (const ca of [null, "", "   "]) {
        assert.deepEqual(
            buildUpstreamTlsTransport(null, true, ca),
            { insecureSkipVerify: false },
            "An empty CA must not create a rootCAs entry"
        );
    }
});

test("supports verification with whitespace-only SNI", () => {
    assert.deepEqual(
        buildUpstreamTlsTransport("   ", true, CA_PEM),
        { insecureSkipVerify: false, rootCAs: [CA_PEM] },
        "TLS verification with a CA must work without custom SNI"
    );
});

test("preserves default transport with whitespace-only SNI", () => {
    const unverifiedWithoutSni = createConfig();
    attachUpstreamTlsTransport(
        unverifiedWithoutSni,
        "backend-service",
        "backend-transport",
        "  ",
        false,
        CA_PEM
    );
    assert.deepEqual(
        unverifiedWithoutSni,
        createConfig(),
        "Whitespace-only SNI must preserve the default transport"
    );
});

test("attaches verification-only transport", () => {
    const verifiedWithoutCa = createConfig();
    attachUpstreamTlsTransport(
        verifiedWithoutCa,
        "backend-service",
        "backend-transport",
        null,
        true
    );
    assert.deepEqual(
        verifiedWithoutCa.http.serversTransports["backend-transport"],
        { insecureSkipVerify: false },
        "Verification without SNI or custom CA still requires a transport"
    );
    assert.deepEqual(
        verifiedWithoutCa.http.services["backend-service"].loadBalancer,
        { serversTransport: "backend-transport" },
        "Verification without SNI or custom CA must attach the transport"
    );
});

test("creates the transport map when absent", () => {
    const configWithoutTransportMap: Parameters<
        typeof attachUpstreamTlsTransport
    >[0] = {
        http: {
            services: {
                "backend-service": {
                    loadBalancer: {} as { serversTransport?: string }
                }
            }
        }
    };
    attachUpstreamTlsTransport(
        configWithoutTransportMap,
        "backend-service",
        "backend-transport",
        null,
        true,
        CA_PEM
    );
    assert.deepEqual(
        configWithoutTransportMap.http,
        {
            services: {
                "backend-service": {
                    loadBalancer: { serversTransport: "backend-transport" }
                }
            },
            serversTransports: {
                "backend-transport": {
                    insecureSkipVerify: false,
                    rootCAs: [CA_PEM]
                }
            }
        },
        "The serversTransports map must be created when absent"
    );
});

test("preserves other transport configurations", () => {
    // Avoid modifying other resources' transport configuration.
    const independentServices = createConfig();
    independentServices.http.services["backend-service"].loadBalancer = {
        serversTransport: "previous-transport"
    };
    independentServices.http.serversTransports["previous-transport"] = {
        serverName: "other.example.com",
        insecureSkipVerify: false
    };
    attachUpstreamTlsTransport(
        independentServices,
        "backend-service",
        "backend-transport",
        null,
        true,
        CA_PEM
    );
    assert.deepEqual(
        independentServices.http.serversTransports["previous-transport"],
        { serverName: "other.example.com", insecureSkipVerify: false },
        "Adding a new transport must preserve existing transports"
    );
    assert.deepEqual(
        independentServices.http.services["backend-service"].loadBalancer,
        { serversTransport: "backend-transport" },
        "Only the selected service must reference the new transport"
    );
});
