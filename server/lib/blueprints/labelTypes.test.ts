import { test } from "node:test";
import assert from "node:assert/strict";
import { processContainerLabels } from "./parseDockerContainers";
import { ConfigSchema } from "./types";

// Parses the labels of each container the way applyNewtDockerBlueprint does
function parseLabels(...containers: Record<string, string>[]) {
    return ConfigSchema.parse(
        processContainerLabels(
            containers.map((labels) => ({
                id: "app",
                name: "app",
                image: "app",
                state: "running",
                status: "",
                ports: null,
                created: 0,
                networks: {},
                hostname: "app",
                labels
            }))
        )
    );
}

function publicResource(labels: Record<string, string>) {
    const p = "pangolin.public-resources.app";
    const config = parseLabels({
        [`${p}.name`]: "App",
        [`${p}.mode`]: "http",
        [`${p}.full-domain`]: "app.example.com",
        ...Object.fromEntries(
            Object.entries(labels).map(([key, value]) => [`${p}.${key}`, value])
        )
    });
    return config["proxy-resources"].app;
}

function privateResource(labels: Record<string, string>) {
    const p = "pangolin.private-resources.db";
    const config = parseLabels({
        [`${p}.name`]: "DB",
        [`${p}.mode`]: "host",
        [`${p}.destination`]: "10.0.0.5",
        ...Object.fromEntries(
            Object.entries(labels).map(([key, value]) => [`${p}.${key}`, value])
        )
    });
    return config["client-resources"].db;
}

test("a single port in tcp-ports or udp-ports stays text", () => {
    const resource = privateResource({ "tcp-ports": "22", "udp-ports": "53" });

    assert.equal(resource["tcp-ports"], "22");
    assert.equal(resource["udp-ports"], "53");
});

test("text fields keep values that look like a number or boolean", () => {
    const resource = publicResource({
        name: "2048",
        "labels[0]": "2026",
        "auth.password": "12345678901234567890",
        "auth.basic-auth.user": "1000",
        "auth.basic-auth.password": "1.10",
        "response-headers[0].name": "Access-Control-Allow-Credentials",
        "response-headers[0].value": "true",
        "response-headers[1].name": "X-XSS-Protection",
        "response-headers[1].value": "0"
    });

    assert.equal(resource.name, "2048");
    assert.deepEqual(resource.labels, ["2026"]);
    assert.equal(resource.auth?.password, "12345678901234567890");
    assert.equal(resource.auth?.["basic-auth"]?.user, "1000");
    assert.equal(resource.auth?.["basic-auth"]?.password, "1.10");
    assert.deepEqual(resource["response-headers"], [
        { name: "Access-Control-Allow-Credentials", value: "true" },
        { name: "X-XSS-Protection", value: "0" }
    ]);
});

test("number and boolean fields are still converted", () => {
    const resource = publicResource({
        ssl: "true",
        "auth.sso-enabled": "false",
        "targets[1].method": "http",
        "targets[1].port": "8080",
        "targets[1].enabled": "false",
        "targets[1].healthcheck.hostname": "app",
        "targets[1].healthcheck.port": "8081"
    });

    assert.equal(resource.ssl, true);
    assert.equal(resource.auth?.["sso-enabled"], false);
    const [unused, target] = resource.targets;
    assert.equal(unused, null);
    assert.equal(target?.port, 8080);
    assert.equal(target?.enabled, false);
    assert.equal(target?.healthcheck?.port, 8081);
});

test("a resource split over two containers is converted too", () => {
    const p = "pangolin.public-resources.app";
    const config = parseLabels(
        {
            [`${p}.targets[1].method`]: "http",
            [`${p}.targets[1].port`]: "8080"
        },
        {
            [`${p}.name`]: "App",
            [`${p}.mode`]: "http",
            [`${p}.full-domain`]: "app.example.com",
            [`${p}.targets[0].method`]: "http",
            [`${p}.targets[0].port`]: "80"
        }
    );

    assert.deepEqual(
        config["proxy-resources"].app.targets.map((target) => target?.port),
        [80, 8080]
    );
});
