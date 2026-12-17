import { test } from "node:test";
import assert from "node:assert/strict";
import { configSchema } from "./readConfigFile";

const baseConfig = {
    app: { dashboard_url: "http://localhost:3002" },
    gerbil: { base_endpoint: "localhost:3002" },
    server: { secret: "test-secret" }
};

test("config without any domains is valid", () => {
    const result = configSchema.safeParse(baseConfig);
    if (!result.success) {
        assert.fail(JSON.stringify(result.error.issues));
    }
});

test("config with an empty domains object is valid", () => {
    const result = configSchema.safeParse({ ...baseConfig, domains: {} });
    if (!result.success) {
        assert.fail(JSON.stringify(result.error.issues));
    }
});

test("config with a domain is valid", () => {
    const result = configSchema.safeParse({
        ...baseConfig,
        domains: { domain1: { base_domain: "example.com" } }
    });
    if (!result.success) {
        assert.fail(JSON.stringify(result.error.issues));
    }
});
