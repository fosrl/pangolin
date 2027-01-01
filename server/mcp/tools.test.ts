import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { authenticated } from "#dynamic/routers/integration";
import { build } from "@server/build";
import type { ApiCaller, ApiRequest } from "./apiCaller";
import { ApiError, restrictApiCaller } from "./apiCaller";
import {
    buildOperationCatalog,
    objectShape,
    paramsAccepted,
    schemaAccepts,
    type OperationKey
} from "./operations";
import { prepareTools } from "./registry";
import { resolveTime, type ToolContext } from "./tool";
import { ALL_TOOLS } from "./tools";
import { isReadToolName } from "@app/lib/aiAssistantNavigation";

const catalog = buildOperationCatalog(authenticated);
const prepared = prepareTools(ALL_TOOLS, catalog);
const byName = new Map(prepared.map((p) => [p.tool.name, p]));

type Call = { op: OperationKey; request: ApiRequest };

/** canned API responses, enough for the composite tools to carry on */
const RESPONSES: Partial<Record<OperationKey, unknown>> = {
    "GET /pick-org-defaults": {
        subnet: "100.90.128.0/20",
        utilitySubnet: "100.96.128.0/20"
    },
    "PUT /org": { orgId: "acme-two", name: "Acme Two" },
    "PUT /org/{orgId}/site": {
        siteId: 11,
        niceId: "test-site",
        name: "Test",
        type: "newt",
        newtId: "newtid",
        secret: "newtsecret"
    },
    "GET /org/{orgId}/pick-site-defaults": {
        exitNodeId: 1,
        address: "100.89.128.1/24",
        publicKey: "serverpubkey",
        name: "node",
        listenPort: 51820,
        endpoint: "pangolin.example.com",
        subnet: "100.89.128.4/30",
        newtId: "newtid2",
        newtSecret: "newtsecret2"
    },
    "GET /site/{siteId}": {
        siteId: 11,
        orgId: "acme",
        type: "newt",
        newtId: "n"
    },
    "PUT /org/{orgId}/public-resource": {
        resourceId: 21,
        niceId: "test-resource",
        name: "Test",
        fullDomain: "app.example.com"
    },
    "PUT /public-resource/{resourceId}/target": {
        targetId: 31,
        siteId: 11,
        ip: "10.0.0.5",
        port: 3000
    },
    "PUT /org/{orgId}/private-resource": {
        siteResourceId: 41,
        niceId: "test-private",
        name: "Test",
        mode: "host",
        destination: "192.168.1.210",
        alias: null,
        aliasAddress: "100.96.128.1"
    },
    "GET /org/{orgId}/pick-client-defaults": {
        olmId: "olmid",
        olmSecret: "olmsecret",
        subnet: "100.90.128.5"
    },
    "PUT /org/{orgId}/client": { clientId: 51, niceId: "test-client" },
    "GET /client/{clientId}": { clientId: 51, orgId: "acme", olmId: "o" },
    "PUT /idp/oidc": { idpId: 61, redirectUrl: "https://p.example.com/cb" },
    "PUT /org/{orgId}/idp/oidc": {
        idpId: 61,
        redirectUrl: "https://p.example.com/cb"
    },
    "GET /org/{orgId}/public-resource/{niceId}": { resourceId: 21 },
    "GET /org/{orgId}/private-resource/{niceId}": { siteResourceId: 41 },
    "GET /resource-policy/{resourcePolicyId}": {
        resourcePolicyId: 71,
        sso: true,
        idpId: 61,
        applyRules: false,
        roles: [{ roleId: 2, name: "Member" }],
        users: [{ userId: "u1" }],
        rules: [
            {
                ruleId: 1,
                action: "ACCEPT",
                match: "CIDR",
                value: "10.0.0.0/8",
                priority: 1,
                enabled: true
            }
        ]
    },
    "GET /idp/{idpId}/org": { policies: [{ orgId: "acme" }] },
    "GET /org/{orgId}/pick-remote-exit-node-defaults": {
        remoteExitNodeId: "r".repeat(15),
        secret: "s".repeat(48)
    },
    "GET /org/{orgId}/site-status-histories": {
        "11": {
            days: [
                {
                    date: "2026-12-01",
                    uptimePercent: 90,
                    totalDowntimeSeconds: 8640,
                    downtimeWindows: [
                        {
                            start: 1764547200,
                            end: 1764555840,
                            status: "offline"
                        }
                    ],
                    status: "degraded"
                },
                {
                    date: "2026-12-02",
                    uptimePercent: 100,
                    totalDowntimeSeconds: 0,
                    downtimeWindows: [],
                    status: "good"
                }
            ],
            overallUptimePercent: 95,
            totalDowntimeSeconds: 8640
        }
    }
};

function recordingCaller(calls: Call[]): ApiCaller {
    return {
        async call(op, request = {}) {
            calls.push({ op, request });
            return (RESPONSES[op] ?? {}) as any;
        }
    };
}

const ctxFor = (api: ApiCaller): ToolContext => ({
    api,
    key: {
        apiKeyId: "k",
        name: "test",
        isRoot: true,
        orgIds: [],
        actions: []
    },
    readOnly: false,
    catalog,
    dashboardUrl: "https://pangolin.example.com"
});

async function run(name: string, args: Record<string, unknown>) {
    const p = byName.get(name);
    assert.ok(p, `${name} is not offered on the ${build} build`);
    const parsed = p.schema.safeParse(args);
    assert.ok(
        parsed.success,
        `${name} rejected its sample input: ${parsed.success ? "" : parsed.error.message}`
    );
    const calls: Call[] = [];
    const api = restrictApiCaller(
        recordingCaller(calls),
        [...p.tool.operations, ...(p.tool.optionalOperations ?? [])],
        name
    );
    const result = await p.tool.run(parsed.data, ctxFor(api), args);
    return { calls, result };
}

/** every call a tool made passes the route's own params, query and body schemas */
function assertCallsValid(calls: Call[]) {
    for (const { op, request } of calls) {
        const variants = catalog.variants(op);
        assert.ok(variants.length, `${op} is not in the catalog`);
        const operation = variants[0];

        const placeholders = [...operation.path.matchAll(/\{([^}]+)\}/g)].map(
            (m) => m[1]
        );
        for (const name of placeholders) {
            assert.ok(
                request.params?.[name] !== undefined,
                `${op}: missing path param ${name}`
            );
        }
        if (operation.params) {
            assert.ok(
                paramsAccepted(operation.params, request.params),
                `${op} params ${JSON.stringify(request.params)}`
            );
        }
        if (operation.query) {
            assert.ok(
                paramsAccepted(operation.query, request.query),
                `${op} query ${JSON.stringify(request.query)}`
            );
        }
        const bodies = variants.filter((v) => v.body);
        if (bodies.length) {
            assert.ok(
                bodies.some((v) => schemaAccepts(v.body!, request.body ?? {})),
                `${op} body ${JSON.stringify(request.body)}: ${
                    bodies[0].body!.safeParse(request.body ?? {}).error?.message
                }`
            );
        }
    }
}

describe("MCP tool catalog", () => {
    test("every tool's input builds and converts to JSON Schema", () => {
        // prepareTools above would have thrown; check the output shape too
        assert.ok(prepared.length > 0);
        for (const { tool, jsonSchema } of prepared) {
            assert.equal(jsonSchema.type, "object", tool.name);
            assert.ok(tool.description.length > 10, `${tool.name} description`);
        }
    });

    test("tool names are unique and snake_case", () => {
        const names = ALL_TOOLS.map((t) => t.name);
        assert.equal(new Set(names).size, names.length);
        for (const n of names) assert.match(n, /^[a-z][a-z0-9_]*$/);
    });

    test("every tool is offered on paid builds", () => {
        // on OSS, tools for enterprise-only routes are hidden; on enterprise
        // and SaaS every tool must find its routes, so a renamed or unmounted
        // route shows up here instead of silently hiding a tool
        if (build === "oss") return;
        const hidden = ALL_TOOLS.filter((t) => !byName.has(t.name)).map(
            (t) =>
                `${t.name}: ${t.operations.filter((o) => !catalog.has(o)).join(", ")}`
        );
        assert.deepEqual(hidden, []);
    });

    test("tools that only read are marked read", () => {
        for (const { tool } of prepared) {
            if (tool.kind !== "read" || tool.callsAnyOperation) continue;
            const writes = [
                ...tool.operations,
                ...(tool.optionalOperations ?? [])
            ].filter((op) => !op.startsWith("GET "));
            // a POST that only reads (an API integration test) is allowed
            for (const op of writes) {
                assert.match(
                    op,
                    /\/test$/,
                    `${tool.name} is read but calls ${op}`
                );
            }
        }
    });

    test("operations come from routes the integration API serves", () => {
        // the YAML blueprint body is registered for the dashboard API only
        assert.ok(catalog.has("PUT /org/{orgId}/blueprint"));
        assert.ok(catalog.has("GET /org/{orgId}/sites"));
        // registered in OpenAPI but only served on the dashboard API (it
        // checks the signed-in user's own session)
        assert.equal(
            catalog.has("GET /org/{orgId}/user/{userId}/check"),
            false
        );
    });

    test("object shapes look through intersections and unions", () => {
        const update = catalog.get("POST /public-resource/{resourceId}");
        assert.ok(objectShape(update.body)?.sso);
        assert.ok(
            catalog.field("PUT /org/{orgId}/public-resource", "proxyPort")
        );
    });
});

describe("MCP tools send what the routes accept", () => {
    test("create_org fills in the server's default subnets", async () => {
        const { calls, result } = await run("create_org", {
            orgId: "acme-two",
            name: "Acme Two"
        });
        assertCallsValid(calls);
        assert.deepEqual(
            calls.map((c) => c.op),
            ["GET /pick-org-defaults", "PUT /org"]
        );
        assert.deepEqual(calls[1].request.body, {
            orgId: "acme-two",
            name: "Acme Two",
            subnet: "100.90.128.0/20",
            utilitySubnet: "100.96.128.0/20"
        });
        assert.equal((result as any).orgId, "acme-two");

        // an empty IPv6 prefix turns IPv6 over the tunnel off
        const noIpv6 = await run("create_org", {
            orgId: "acme-four",
            name: "Acme Four",
            ipv6Prefix: ""
        });
        assertCallsValid(noIpv6.calls);
        assert.equal((noIpv6.calls[1].request.body as any).ipv6Prefix, "");

        // given subnets are used as they are
        const given = await run("create_org", {
            orgId: "acme-three",
            name: "Acme Three",
            subnet: "10.10.0.0/16",
            utilitySubnet: "10.20.0.0/16"
        });
        assertCallsValid(given.calls);
        assert.deepEqual(
            given.calls.map((c) => c.op),
            ["PUT /org"]
        );
    });

    test("create_site creates a connector site and returns install commands", async () => {
        const { calls, result } = await run("create_site", {
            orgId: "acme",
            name: "Home lab"
        });
        assertCallsValid(calls);
        assert.deepEqual(calls[0].request.body, {
            name: "Home lab",
            type: "newt"
        });
        const r = result as any;
        assert.equal(r.credentials.secret, "newtsecret");
        assert.match(r.install.run, /--id newtid --secret newtsecret/);
    });

    test("create_basic_wireguard_site uses the picked subnet and exit node", async () => {
        const { calls, result } = await run("create_basic_wireguard_site", {
            orgId: "acme",
            name: "Router",
            publicKey: "x".repeat(43) + "="
        });
        assertCallsValid(calls);
        const body = calls[1].request.body as any;
        assert.equal(body.subnet, "100.89.128.4/30");
        assert.equal(body.exitNodeId, 1);
        assert.match((result as any).wireguardConfig, /\[Peer\]/);
    });

    test("regenerate_site_credentials sends a fresh secret", async () => {
        const { calls } = await run("regenerate_site_credentials", {
            siteId: 11
        });
        assertCallsValid(calls);
        const rekey = calls.find((c) => c.op.includes("re-key"))!;
        assert.equal((rekey.request.body as any).secret, "newtsecret2");
    });

    test("create_http_resource creates the resource, targets and access", async () => {
        const { calls } = await run("create_http_resource", {
            orgId: "acme",
            name: "Grafana",
            domainId: "domain1",
            subdomain: "grafana",
            targets: [
                { siteId: 11, ip: "10.0.0.5", port: 3000 },
                { siteId: 11, ip: "10.0.0.6", port: 3000, method: "https" }
            ],
            access: { roleIds: [2], userIds: ["u1"] }
        });
        assertCallsValid(calls);
        assert.deepEqual(
            calls.map((c) => c.op),
            [
                "PUT /org/{orgId}/public-resource",
                "PUT /public-resource/{resourceId}/target",
                "PUT /public-resource/{resourceId}/target",
                "POST /public-resource/{resourceId}/roles/add",
                "POST /public-resource/{resourceId}/users/add"
            ]
        );
        assert.equal((calls[1].request.body as any).method, "http");
        assert.equal((calls[2].request.body as any).method, "https");
    });

    test("create_http_resource reports a failed follow-up instead of hiding it", async () => {
        const p = byName.get("create_http_resource")!;
        const args = {
            orgId: "acme",
            name: "Grafana",
            domainId: "d",
            targets: [{ siteId: 11, ip: "10.0.0.5", port: 3000 }]
        };
        const api: ApiCaller = {
            async call(op) {
                if (op.endsWith("/target")) throw new Error("site offline");
                return RESPONSES[op] as any;
            }
        };
        const result: any = await p.tool.run(
            p.schema.parse(args),
            ctxFor(api),
            args
        );
        assert.equal(result.resource.resourceId, 21);
        assert.match(result.warning, /site offline/);
    });

    test("create_tcp_udp_resource and create_browser_access_resource", async () => {
        const raw = await run("create_tcp_udp_resource", {
            orgId: "acme",
            name: "Minecraft",
            protocol: "tcp",
            proxyPort: 25565,
            targets: [{ siteId: 11, ip: "10.0.0.7", port: 25565 }]
        });
        assertCallsValid(raw.calls);

        const ssh = await run("create_browser_access_resource", {
            orgId: "acme",
            mode: "ssh",
            name: "Server shell",
            domainId: "d",
            subdomain: "shell",
            target: { siteId: 11, ip: "10.0.0.8", port: 22 }
        });
        assertCallsValid(ssh.calls);
        assert.equal((ssh.calls[1].request.body as any).mode, "ssh");
    });

    test("set_public_resource_auth maps each setting to its route", async () => {
        const { calls } = await run("set_public_resource_auth", {
            resourceId: 21,
            sso: true,
            roleIds: [2, 3],
            userIds: [],
            password: null,
            pincode: "123456",
            emails: ["a@example.com"],
            headerAuth: { user: "robot", password: "long-secret" }
        });
        assertCallsValid(calls);
        assert.equal(calls.length, 7);
    });

    test("private resource tools send each mode's fields", async () => {
        const cases: [string, Record<string, unknown>][] = [
            [
                "create_private_host_resource",
                {
                    siteIds: [11],
                    destination: "10.0.0.5",
                    tcpPortRangeString: "22,443",
                    roleIds: [2]
                }
            ],
            [
                "create_private_cidr_resource",
                { siteIds: [11], destination: "192.168.1.0/24" }
            ],
            [
                "create_private_http_resource",
                {
                    siteIds: [11],
                    destination: "10.0.0.5",
                    destinationPort: 8080,
                    scheme: "http",
                    domainId: "d",
                    subdomain: "wiki"
                }
            ],
            [
                "create_private_ssh_resource",
                { siteIds: [11], destination: "10.0.0.5" }
            ],
            ["create_exit_node_resource", { siteIds: [11] }]
        ];
        for (const [name, args] of cases) {
            const { calls } = await run(name, {
                orgId: "acme",
                name: "Thing",
                ...args
            });
            assertCallsValid(calls);
        }
    });

    test("read tools, and only they, are named with a read verb", () => {
        // the dashboard assistant tells changes apart by name
        for (const tool of ALL_TOOLS) {
            assert.equal(
                isReadToolName(tool.name),
                tool.kind === "read",
                `${tool.name} (${tool.kind}): read tools start with describe/export/get/list/lookup/query/search/test_, others don't`
            );
        }
    });

    test("a new private resource is reached at its destination, never its alias address", async () => {
        const { result } = await run("create_private_host_resource", {
            orgId: "acme",
            name: "Thing",
            siteIds: [11],
            destination: "192.168.1.210"
        });
        const text = JSON.stringify(result);
        assert.doesNotMatch(text, /aliasAddress|100\.96\.128\.1/);
        assert.match((result as { next: string }).next, /"192\.168\.1\.210"/);
    });

    test("grant and revoke private resource access", async () => {
        for (const name of [
            "grant_private_resource_access",
            "revoke_private_resource_access"
        ]) {
            const { calls } = await run(name, {
                siteResourceId: 41,
                roleIds: [2],
                userIds: ["u1"],
                clientIds: [51]
            });
            assertCallsValid(calls);
            assert.equal(calls.length, 3);
        }
    });

    test("granting access skips who already has it", async () => {
        const cases: [string, Record<string, unknown>][] = [
            [
                "grant_public_resource_access",
                {
                    resourceId: 21,
                    roleIds: [2, 3],
                    userIds: ["u1", "u2"],
                    emails: ["a@example.com", "b@example.com"]
                }
            ],
            [
                "grant_private_resource_access",
                {
                    siteResourceId: 41,
                    roleIds: [2, 3],
                    userIds: ["u1", "u2"],
                    clientIds: [51, 52]
                }
            ]
        ];
        for (const [name, args] of cases) {
            const { tool, schema } = byName.get(name)!;
            const grant = async (status: number) => {
                const added: unknown[] = [];
                const api: ApiCaller = {
                    async call(op, request) {
                        if (!op.endsWith("/add")) return {} as any;
                        added.push(...Object.values(request!.body as object));
                        throw new ApiError(status, "refused", op);
                    }
                };
                await tool.run(schema.parse(args), ctxFor(api), args);
                return added;
            };
            const { resourceId, siteResourceId, ...lists } = args;
            assert.deepEqual(
                await grant(409),
                Object.values(lists).flat(),
                name
            );
            await assert.rejects(grant(404), /refused/, name);
        }
    });

    test("create_machine_client uses the picked credentials", async () => {
        const { calls, result } = await run("create_machine_client", {
            orgId: "acme",
            name: "CI runner"
        });
        assertCallsValid(calls);
        assert.match(
            (result as any).install.run,
            /--id olmid --secret olmsecret/
        );
    });

    test("IdP tools send the provider's type and endpoints", async () => {
        const google = await run("create_google_idp", {
            orgId: "acme",
            name: "Google",
            clientId: "cid",
            clientSecret: "secret",
            autoProvision: true,
            roleMapping: "'Member'"
        });
        assertCallsValid(google.calls);
        const googleBody = google.calls[0].request.body as any;
        assert.equal(googleBody.variant, "google");

        const azure = await run("create_azure_idp", {
            name: "Entra",
            tenantId: "tenant-123",
            clientId: "cid",
            clientSecret: "secret"
        });
        assertCallsValid(azure.calls);
        const azureBody = azure.calls[0].request.body as any;
        assert.equal(azureBody.variant, "azure");
        assert.match(
            azureBody.authUrl,
            /login\.microsoftonline\.com\/tenant-123\//
        );

        const okta = await run("create_okta_idp", {
            name: "Okta",
            oktaDomain: "https://acme.okta.com/",
            authServerId: "default",
            clientId: "cid"
        });
        assertCallsValid(okta.calls);
        assert.equal(
            (okta.calls[0].request.body as any).tokenUrl,
            "https://acme.okta.com/oauth2/default/v1/token"
        );

        const jumpcloud = await run("create_jumpcloud_idp", {
            name: "JumpCloud",
            region: "eu",
            clientId: "cid",
            clientSecret: "secret",
            directoryApi: { clientId: "sa_123", clientSecret: "sasecret" },
            directorySyncEnabled: true
        });
        assertCallsValid(jumpcloud.calls);
        const jumpcloudBody = jumpcloud.calls[0].request.body as any;
        assert.equal(jumpcloudBody.variant, "jumpcloud");
        assert.equal(
            jumpcloudBody.authUrl,
            "https://oauth.id.eu.jumpcloud.com/oauth2/auth"
        );
        assert.equal(
            jumpcloudBody.tokenUrl,
            "https://oauth.id.eu.jumpcloud.com/oauth2/token"
        );
        assert.equal(jumpcloudBody.apiIntegrationEnabled, true);
        assert.deepEqual(jumpcloudBody.apiConfig, {
            clientId: "sa_123",
            clientSecret: "sasecret"
        });

        // the US data center when no region is given
        const jumpcloudUs = await run("create_jumpcloud_idp", {
            name: "JumpCloud",
            clientId: "cid"
        });
        assertCallsValid(jumpcloudUs.calls);
        assert.equal(
            (jumpcloudUs.calls[0].request.body as any).authUrl,
            "https://oauth.id.jumpcloud.com/oauth2/auth"
        );

        // a service account without its secret is refused before any call
        assert.equal(
            byName.get("create_jumpcloud_idp")!.schema.safeParse({
                name: "JumpCloud",
                directoryApi: { clientId: "sa_123" }
            }).success,
            false
        );

        const oidc = await run("create_oidc_idp", {
            name: "Authentik",
            authUrl: "https://auth.example.com/authorize",
            tokenUrl: "https://auth.example.com/token",
            clientId: "cid"
        });
        assertCallsValid(oidc.calls);
    });

    test("set_idp_sign_out turns sign-out on per provider", async () => {
        /** runs the tool against an IdP of the given type */
        async function signOut(
            idpOidcConfig: Record<string, unknown>,
            args: Record<string, unknown>
        ) {
            const p = byName.get("set_idp_sign_out")!;
            const parsed = p.schema.parse({ idpId: 7, ...args });
            const calls: Call[] = [];
            const api = restrictApiCaller(
                {
                    async call(op, request = {}) {
                        calls.push({ op, request });
                        return (
                            op === "GET /idp/{idpId}"
                                ? { idp: { idpId: 7 }, idpOidcConfig }
                                : {}
                        ) as any;
                    }
                },
                [...p.tool.operations, ...(p.tool.optionalOperations ?? [])],
                "set_idp_sign_out"
            );
            const result = await p.tool.run(parsed, ctxFor(api), args);
            return { calls, result: result as any };
        }

        // Okta finds its end session URL from the sign-in URL
        const okta = await signOut(
            {
                variant: "okta",
                authUrl: "https://acme.okta.com/oauth2/default/v1/authorize"
            },
            { enabled: true }
        );
        assertCallsValid(okta.calls);
        assert.deepEqual(okta.calls[1].request.body, { rpLogoutEnabled: true });
        assert.equal(
            okta.result.endSessionUrl,
            "https://acme.okta.com/oauth2/default/v1/logout"
        );
        assert.equal(
            okta.result.postLogoutRedirectUri,
            "https://pangolin.example.com/auth/login"
        );
        assert.match(okta.result.registerIt, /Sign-out redirect URIs/);

        // a generic provider needs the URL, and gets it sent
        await assert.rejects(
            signOut(
                { variant: "oidc", authUrl: "https://sso.example.com/auth" },
                { enabled: true }
            ),
            /needs its end session URL/
        );
        const oidc = await signOut(
            { variant: "oidc", authUrl: "https://sso.example.com/auth" },
            {
                enabled: true,
                endSessionUrl: "https://sso.example.com/logout"
            }
        );
        assertCallsValid(oidc.calls);
        assert.deepEqual(oidc.calls[1].request.body, {
            rpLogoutEnabled: true,
            endSessionUrl: "https://sso.example.com/logout"
        });

        // Google can't, and nothing is changed
        const google = signOut(
            {
                variant: "google",
                authUrl: "https://accounts.google.com/o/oauth2/v2/auth"
            },
            { enabled: true }
        );
        await assert.rejects(google, /Google doesn't support/);

        // turning it off works for any provider
        const off = await signOut({ variant: "google" }, { enabled: false });
        assertCallsValid(off.calls);
        assert.deepEqual(off.calls[1].request.body, {
            rpLogoutEnabled: false
        });
        assert.equal(off.result.signOut, "off");
    });

    test("apply_blueprint sends YAML as base64 JSON", async () => {
        const { calls } = await run("apply_blueprint", {
            orgId: "acme",
            blueprint: "public-resources:\n  app:\n    name: App\n"
        });
        assertCallsValid(calls);
        const sent = JSON.parse(
            Buffer.from(
                (calls[0].request.body as any).blueprint,
                "base64"
            ).toString()
        );
        assert.deepEqual(sent, {
            "public-resources": { app: { name: "App" } }
        });
    });

    test("log tools resolve relative times and cap rows", async () => {
        const { calls, result } = await run("query_request_logs", {
            orgId: "acme",
            timeStart: "24h",
            action: false,
            limit: 10
        });
        assertCallsValid(calls);
        const q = calls[0].request.query!;
        assert.equal(q.limit, 10);
        assert.ok(Date.parse(q.timeStart as string) < Date.now());
        assert.ok((result as any).paging);

        const usage = await run("get_ai_usage", {
            orgId: "acme",
            breakdown: "providers",
            timeStart: "7d"
        });
        assertCallsValid(usage.calls);
        assert.equal(
            usage.calls[0].op,
            "GET /org/{orgId}/logs/ai/usage/providers"
        );
    });

    test("pass-through tools split inputs into path, query and body", async () => {
        const list = await run("list_sites", {
            orgId: "acme",
            online: "false",
            pageSize: 5
        });
        assertCallsValid(list.calls);
        assert.deepEqual(list.calls[0].request.params, { orgId: "acme" });
        assert.deepEqual(list.calls[0].request.query, {
            online: "false",
            pageSize: 5
        });

        const update = await run("update_public_resource", {
            resourceId: 21,
            enabled: false,
            stickySession: true
        });
        assertCallsValid(update.calls);
        assert.deepEqual(update.calls[0].request.body, {
            enabled: false,
            stickySession: true
        });
    });

    test("a tool can't call an operation it didn't declare", async () => {
        const api = restrictApiCaller(recordingCaller([]), [], "x");
        await assert.rejects(
            api.call("GET /org/{orgId}/sites"),
            /not in its operations/
        );
    });
});

describe("resolveTime", () => {
    const now = new Date("2026-01-10T12:00:00Z");
    test("relative values count back from now", () => {
        assert.equal(resolveTime("24h", now), "2026-01-09T12:00:00.000Z");
        assert.equal(resolveTime("7d", now), "2026-01-03T12:00:00.000Z");
        assert.equal(resolveTime("30m", now), "2026-01-10T11:30:00.000Z");
    });
    test("ISO dates pass through and junk is refused", () => {
        assert.equal(
            resolveTime("2026-01-01T00:00:00Z", now),
            "2026-01-01T00:00:00.000Z"
        );
        assert.equal(resolveTime(undefined, now), undefined);
        assert.throws(() => resolveTime("yesterday-ish", now), /Invalid time/);
    });
});

describe("MCP tools for operations added with the coverage review", () => {
    test("single-route tools send valid requests", async () => {
        const cases: [string, Record<string, unknown>][] = [
            ["restart_site", { siteId: 11 }],
            ["approve_site", { siteId: 11 }],
            ["reject_site", { siteId: 11 }],
            [
                "add_domain",
                { orgId: "acme", type: "wildcard", baseDomain: "example.com" }
            ],
            ["restart_domain_verification", { orgId: "acme", domainId: "d" }],
            [
                "share_domain_with_org",
                { orgId: "acme", domainId: "d", sourceOrgId: "other" }
            ],
            ["remove_domain_from_org", { orgId: "acme", domainId: "d" }],
            ["restart_certificate", { orgId: "acme", certId: 5 }],
            ["get_user_login_claims", { orgId: "acme", userId: "u1" }],
            [
                "set_dns_block_page",
                { orgId: "acme", title: "Blocked", message: null }
            ],
            [
                "test_event_streaming_destination",
                { orgId: "acme", type: "http", config: "{}" }
            ],
            [
                "update_event_streaming_destination",
                { orgId: "acme", destinationId: 3, enabled: false }
            ],
            [
                "create_ai_provider_target",
                {
                    providerId: 1,
                    siteId: 11,
                    ip: "10.0.0.9",
                    port: 11434,
                    mode: "http"
                }
            ],
            ["remove_idp_org_policy", { idpId: 61, orgId: "acme" }],
            [
                "link_idp_to_org",
                { orgId: "acme", idpId: 61, sourceOrgId: "other" }
            ]
        ];
        for (const [name, args] of cases) {
            if (!byName.has(name) && build === "oss") continue;
            const { calls } = await run(name, args);
            assertCallsValid(calls);
            assert.equal(calls.length, 1, name);
        }
    });

    test("get tools look up nice IDs", async () => {
        const pub = await run("get_public_resource", {
            orgId: "acme",
            niceId: "test-resource"
        });
        assertCallsValid(pub.calls);
        assert.equal(
            pub.calls[0].op,
            "GET /org/{orgId}/public-resource/{niceId}"
        );
        assert.equal(pub.calls[1].request.params?.resourceId, 21);

        const priv = await run("get_private_resource", {
            orgId: "acme",
            niceId: "test-private"
        });
        assertCallsValid(priv.calls);
        assert.equal(priv.calls[1].request.params?.resourceId, 41);

        const client = await run("get_client", { orgId: "acme", niceId: "c" });
        assertCallsValid(client.calls);
        assert.equal(client.calls[0].op, "GET /org/{orgId}/client/{niceId}");

        await assert.rejects(
            run("get_client", {}),
            /clientId, or orgId and niceId/
        );
    });

    test("get_uptime_history sums up the days with downtime", async () => {
        const { calls, result } = await run("get_uptime_history", {
            orgId: "acme",
            of: "sites",
            ids: [11],
            days: 7
        });
        assertCallsValid(calls);
        assert.deepEqual(calls[0].request.query, {
            siteIds: [11],
            days: 7,
            tzOffsetMinutes: 0
        });
        const item = (result as any).items[11];
        assert.equal(item.overallUptimePercent, 95);
        assert.equal(item.firstDayWithData, "2026-12-01");
        assert.equal(item.daysWithDowntime.length, 1);
        assert.equal(item.daysWithDowntime[0].windows[0].status, "offline");
    });

    test("get_uptime_history reports no data instead of 100%", async () => {
        const p = byName.get("get_uptime_history")!;
        const args = { orgId: "acme", of: "sites", ids: [11, 12] };
        // the API says 100% for an item with nothing recorded
        const api: ApiCaller = {
            async call() {
                return {
                    "11": {
                        days: [
                            {
                                date: "2026-12-01",
                                uptimePercent: 100,
                                totalDowntimeSeconds: 0,
                                downtimeWindows: [],
                                status: "no_data"
                            }
                        ],
                        overallUptimePercent: 100,
                        totalDowntimeSeconds: 0
                    }
                } as any;
            }
        };
        const result: any = await p.tool.run(
            p.schema.parse(args),
            ctxFor(api),
            args
        );
        assert.equal(result.items[11].noData, true);
        assert.equal(result.items[11].overallUptimePercent, undefined);
        assert.equal(result.items[12].noData, true);
    });

    test("export_blueprint and get_certificate_status", async () => {
        for (const of of ["site", "public_resource", "private_resource"]) {
            const { calls } = await run("export_blueprint", { of, id: 11 });
            assertCallsValid(calls);
        }
        const certs = await run("get_certificate_status", {
            orgId: "acme",
            domains: ["app.example.com", "b.example.com"]
        });
        assertCallsValid(certs.calls);
    });

    test("update_resource_policy keeps the access settings it wasn't given", async () => {
        const { calls, result } = await run("update_resource_policy", {
            resourcePolicyId: 71,
            name: "Staff",
            roleIds: [3],
            pincode: "123456",
            emails: [],
            headerAuth: null,
            applyRules: true
        });
        assertCallsValid(calls);
        const access = calls.find((c) => c.op.endsWith("/access-control"))!;
        assert.deepEqual(access.request.body, {
            sso: true,
            roleIds: [3],
            userIds: ["u1"],
            skipToIdpId: 61
        });
        const rules = calls.find((c) => c.op.endsWith("/rules"))!;
        assert.equal((rules.request.body as any).rules.length, 1);
        const whitelist = calls.find((c) => c.op.endsWith("/whitelist"))!;
        assert.deepEqual(whitelist.request.body, {
            emailWhitelistEnabled: false,
            emails: []
        });
        assert.equal((result as any).done.length, 6);

        const policy = await run("get_resource_policy", {
            orgId: "acme",
            niceId: "staff"
        });
        assertCallsValid(policy.calls);
    });

    test("IdP tools pick the org or global routes", async () => {
        const link = await run("create_idp_test_link", {
            idpId: 61,
            label: "alice"
        });
        assertCallsValid(link.calls);
        assert.equal(link.calls[0].op, "PUT /idp/{idpId}/oidc/test-links");

        const latest = await run("get_idp_test_result", { idpId: 61 });
        assertCallsValid(latest.calls);
        const one = await run("get_idp_test_result", {
            idpId: 61,
            linkId: "abc"
        });
        assertCallsValid(one.calls);

        // the org already has a policy, so it is updated
        const update = await run("set_idp_org_policy", {
            idpId: 61,
            orgId: "acme",
            roleMapping: "'Member'"
        });
        assertCallsValid(update.calls);
        assert.equal(update.calls[1].op, "POST /idp/{idpId}/org/{orgId}");
        const create = await run("set_idp_org_policy", {
            idpId: 61,
            orgId: "other",
            roleMapping: "'Member'"
        });
        assert.equal(create.calls[1].op, "PUT /idp/{idpId}/org/{orgId}");

        if (build !== "oss") {
            const lookup = await run("lookup_idp_directory_user", {
                orgId: "acme",
                idpId: 61,
                email: "a@example.com"
            });
            assertCallsValid(lookup.calls);
        }
    });

    test("AI governance tools send valid requests", async () => {
        const overview = await run("get_ai_governance_overview", {
            orgId: "acme"
        });
        assertCallsValid(overview.calls);
        assert.equal(
            (overview.result as any).dashboard,
            "https://pangolin.example.com/acme/settings/ai-governance"
        );

        const role = await run("update_role_ai_governance", {
            roleId: 2,
            enabled: true,
            requireApproval: true,
            apps: { "chatgpt-web": "block", "claude-code": "gateway" },
            gatewaySiteResourceId: 41
        });
        assertCallsValid(role.calls);

        const rules = {
            secretsEnabled: true,
            secretsAction: "redact",
            piiDetectors: [{ type: "EMAIL", action: "detect" }],
            regexRules: [{ name: "Ticket", pattern: "TICKET-\\d+" }]
        };
        const create = await run("create_ai_guardrail", {
            orgId: "acme",
            roleId: 2,
            ...rules
        });
        assertCallsValid(create.calls);
        const update = await run("update_ai_guardrail", {
            guardrailId: 3,
            roleId: null,
            enabled: false
        });
        assertCallsValid(update.calls);
        assert.deepEqual(update.calls[0].request.body, {
            roleId: null,
            enabled: false
        });
    });

    test("AI governance inputs say which apps exist and what is paid", () => {
        const props = (name: string) =>
            byName.get(name)!.jsonSchema.properties as Record<string, any>;
        const role = props("update_role_ai_governance");
        assert.match(role.apps.description, /claude-code/);
        assert.match(role.requireApproval.description, /Paid feature/);
        assert.match(role.gatewaySiteResourceId.description, /Paid feature/);
        for (const name of ["create_ai_guardrail", "update_ai_guardrail"]) {
            for (const field of [
                "secretsEnabled",
                "secretsAction",
                "piiDetectors",
                "regexRules"
            ]) {
                assert.match(
                    props(name)[field].description,
                    /Paid feature/,
                    `${name}.${field}`
                );
            }
        }
    });

    test("enterprise tools send valid requests", async (t) => {
        if (build === "oss") return t.skip("enterprise only");

        const approvals = await run("list_device_approvals", {
            orgId: "acme",
            approvalState: "pending"
        });
        assertCallsValid(approvals.calls);
        const decide = await run("decide_device_approval", {
            orgId: "acme",
            approvalId: 4,
            decision: "approved"
        });
        assertCallsValid(decide.calls);

        const governance = await run("query_ai_governance_logs", {
            orgId: "acme",
            appId: "none",
            action: "blocked",
            actor: "user:abc",
            resource: "public:12",
            timeStart: "24h"
        });
        assertCallsValid(governance.calls);

        // branding merges onto what is there; the route needs every field
        const branding = await run("set_login_page_branding", {
            orgId: "acme",
            primaryColor: "#112233",
            resourceTitle: "Sign in"
        });
        assertCallsValid(branding.calls);
        assert.deepEqual(branding.calls[1].request.body, {
            logoWidth: 100,
            logoHeight: 100,
            primaryColor: "#112233",
            resourceTitle: "Sign in"
        });

        const node = await run("create_remote_exit_node", { orgId: "acme" });
        assertCallsValid(node.calls);
        assert.match((node.result as any).configYaml, /id: "r{15}"/);

        const rekey = await run("regenerate_remote_exit_node_secret", {
            orgId: "acme",
            remoteExitNodeId: "r".repeat(15)
        });
        assertCallsValid(rekey.calls);
        assert.equal((rekey.calls[1].request.body as any).disconnect, true);

        for (const of of ["public", "private"]) {
            const providers = await run("set_resource_ai_providers", {
                of,
                id: 21,
                providers: [{ providerId: 1 }],
                add: [2],
                remove: [3]
            });
            assertCallsValid(providers.calls);
            assert.equal(providers.calls.length, 4);
            const models = await run("set_resource_ai_models", {
                of,
                id: 21,
                add: [{ modelId: 5, listType: "allow" }],
                remove: [6]
            });
            assertCallsValid(models.calls);
            const access = await run("get_resource_ai_access", { of, id: 21 });
            assertCallsValid(access.calls);
        }

        const uptime = await run("get_uptime_history", {
            orgId: "acme",
            of: "health_checks",
            ids: [1, 2]
        });
        assertCallsValid(uptime.calls);
        assert.equal((uptime.result as any).items[1].noData, true);
    });
});
