import { test } from "node:test";
import assert from "node:assert/strict";
import {
    isRouterConfigFile,
    routerConfigChunkIndex,
    routerConfigChunkPath,
    splitRouterConfig
} from "./routerConfigChunks";

function mergeChunks(chunks: Record<string, any>[]): Record<string, any> {
    const merged: Record<string, any> = {};
    for (const chunk of chunks) {
        for (const [section, sectionValue] of Object.entries(chunk)) {
            if (typeof sectionValue !== "object" || sectionValue === null) {
                merged[section] = sectionValue;
                continue;
            }
            merged[section] ??= {};
            for (const [kind, entries] of Object.entries(sectionValue)) {
                if (
                    typeof entries !== "object" ||
                    entries === null ||
                    Array.isArray(entries)
                ) {
                    merged[section][kind] = entries;
                    continue;
                }
                merged[section][kind] ??= {};
                for (const [name, value] of Object.entries(entries as object)) {
                    assert.equal(
                        name in merged[section][kind],
                        false,
                        `${section}.${kind}.${name} is in more than one chunk`
                    );
                    merged[section][kind][name] = value;
                }
            }
        }
    }
    return merged;
}

const config = {
    http: {
        routers: {
            "1-app-router": {
                rule: "Host(`a.example.com`)",
                service: "1-app-service"
            },
            "2-app-router": {
                rule: "Host(`b.example.com`)",
                service: "2-app-service"
            },
            "loginpage-3": { rule: "Host(`login.example.com`)", service: "x" }
        },
        services: {
            "1-app-service": {
                loadBalancer: { servers: [{ url: "http://a" }] }
            },
            "2-app-service": {
                loadBalancer: { servers: [{ url: "http://b" }] }
            }
        },
        middlewares: {
            badger: { plugin: { badger: { apiBaseUrl: "http://api" } } }
        }
    },
    tcp: {
        routers: {
            "4-tcp-router": { rule: "HostSNI(`*`)", service: "4-tcp-service" }
        },
        services: { "4-tcp-service": { loadBalancer: { servers: [] } } },
        serversTransports: {
            "pp-transport-v1": { proxyProtocol: { version: 1 } }
        }
    },
    tls: { options: { "mtls-1": { clientAuth: { caFiles: ["/ca.pem"] } } } }
};

test("every entry lands in exactly one chunk and nothing is lost", () => {
    for (const chunks of [1, 2, 7, 32]) {
        const split = splitRouterConfig(config, chunks);
        assert.equal(split.length, chunks);
        assert.deepEqual(mergeChunks(split), config);
    }
});

test("an entry's chunk doesn't depend on the other entries or their order", () => {
    const reordered = {
        http: {
            routers: {
                "2-app-router": config.http.routers["2-app-router"],
                "1-app-router": config.http.routers["1-app-router"]
            }
        }
    };
    const a = splitRouterConfig(config, 8);
    const b = splitRouterConfig(reordered, 8);
    const index = routerConfigChunkIndex("1-app-router", 8);
    assert.deepEqual(
        a[index].http.routers["1-app-router"],
        b[index].http.routers["1-app-router"]
    );
    // sorted, so the serialized chunk is the same whatever the row order
    const names = (chunk: any) => Object.keys(chunk.http?.routers ?? {});
    for (let i = 0; i < 8; i++) {
        assert.deepEqual(names(b[i]), [...names(b[i])].sort());
    }
});

test("values that aren't maps of named entries go to the first chunk", () => {
    const split = splitRouterConfig(
        { http: { routers: {}, extra: ["x"] }, other: 1 },
        4
    );
    assert.deepEqual(split[0], { http: { extra: ["x"] }, other: 1 });
    assert.deepEqual(split.slice(1), [{}, {}, {}]);
});

test("chunk paths sit next to the single file and are recognised", () => {
    const base = "/var/dynamic/router_config.yml";
    assert.equal(
        routerConfigChunkPath(base, 7),
        "/var/dynamic/router_config_007.yml"
    );
    assert.equal(isRouterConfigFile(base, "router_config.yml"), true);
    assert.equal(isRouterConfigFile(base, "router_config_007.yml"), true);
    assert.equal(isRouterConfigFile(base, "router_config_7.yml"), false);
    assert.equal(isRouterConfigFile(base, "cert_config.yml"), false);
    assert.equal(isRouterConfigFile(base, "dynamic_config.yml"), false);
    assert.equal(
        isRouterConfigFile(base, ".router_config_007.yml.tmp-1-2-abc"),
        false
    );
});
