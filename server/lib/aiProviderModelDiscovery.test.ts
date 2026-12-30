import http from "node:http";
import {
    discoverProviderModels,
    parseUpstreamModelIds,
    type DiscoverableProvider
} from "./aiProviderModelDiscovery";
import { assertEquals, assertEqualsObj } from "@test/assert";

const TEST_SECRET = "test-secret";

function testOpenAiShape() {
    console.log("Running OpenAI listing parse test...");
    assertEqualsObj(
        parseUpstreamModelIds({
            object: "list",
            data: [{ id: "b" }, { id: "a" }]
        }),
        ["a", "b"],
        "`data[].id` is the OpenAI and Anthropic shape"
    );
}

function testGeminiShape() {
    console.log("Running Gemini listing parse test...");
    assertEqualsObj(
        parseUpstreamModelIds({
            models: [{ name: "models/gemini-2.0-flash" }]
        }),
        ["gemini-2.0-flash"],
        "`models[].name` loses its prefix so it matches an allow entry"
    );
}

function testOtherShapes() {
    console.log("Running bare array and junk parse test...");
    assertEqualsObj(
        parseUpstreamModelIds(["local-a", "local-a"]),
        ["local-a"],
        "a bare array of ids is accepted and deduplicated"
    );
    assertEqualsObj(parseUpstreamModelIds(null), [], "null is empty");
    assertEqualsObj(
        parseUpstreamModelIds({ error: "nope" }),
        [],
        "non-list is empty"
    );
    assertEqualsObj(
        parseUpstreamModelIds({ data: [{}] }),
        [],
        "entries without id or name are skipped"
    );
}

async function withServer(
    handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
    run: (baseUrl: string) => Promise<void>
) {
    const server = http.createServer(handler);
    await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve)
    );
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
        await run(`http://127.0.0.1:${port}`);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
}

function provider(
    overrides: Partial<DiscoverableProvider>
): DiscoverableProvider {
    return {
        providerId: 1,
        upstreamUrl: "http://127.0.0.1:1",
        apiKey: null,
        authType: "none",
        headers: null,
        routingMode: "url",
        skipTlsVerification: false,
        discoverModels: true,
        updatedAt: 1,
        ...overrides
    };
}

async function testCachingAndUrl() {
    console.log("Running discovery cache test...");
    let requests = 0;
    const paths: string[] = [];

    await withServer(
        (req, res) => {
            requests += 1;
            paths.push(req.url ?? "");
            if ((req.url ?? "").includes("/missing")) {
                res.statusCode = 404;
                res.end();
                return;
            }
            res.setHeader("content-type", "application/json");
            res.end(
                JSON.stringify({ data: [{ id: "qwen-a" }, { id: "qwen-b" }] })
            );
        },
        async (baseUrl) => {
            // A base URL with the OpenAI path already on it must not double up.
            const local = provider({
                providerId: 9101,
                upstreamUrl: `${baseUrl}/v1`
            });

            assertEqualsObj(
                await discoverProviderModels(local, TEST_SECRET),
                ["qwen-a", "qwen-b"],
                "ids come from the upstream listing"
            );
            assertEquals(
                paths[0],
                "/v1/models",
                "the listing is joined onto the base URL"
            );
            assertEquals(requests, 1, "one call for the first listing");

            await discoverProviderModels(local, TEST_SECRET);
            assertEquals(
                requests,
                1,
                "a cached listing does not hit the upstream"
            );

            await discoverProviderModels(
                { ...local, updatedAt: 2 },
                TEST_SECRET
            );
            assertEquals(requests, 2, "a provider edit invalidates the cache");

            await discoverProviderModels(
                { ...local, discoverModels: false },
                TEST_SECRET
            );
            assertEquals(requests, 2, "discovery off makes no call");

            await discoverProviderModels(
                { ...local, providerId: 9102, routingMode: "target" },
                TEST_SECRET
            );
            assertEquals(requests, 2, "target routing has no upstream to ask");

            // Only headers are needed for an unauthenticated provider, so any
            // secret works here; the encrypted-key path is covered by the app.
            const failing = await discoverProviderModels(
                provider({
                    providerId: 9103,
                    upstreamUrl: `${baseUrl}/missing`
                }),
                TEST_SECRET
            );
            assertEqualsObj(
                failing,
                [],
                "a 404 listing is empty, not an error"
            );
        }
    );
}

async function testUnreachableUpstream() {
    console.log("Running unreachable upstream test...");
    const models = await discoverProviderModels(
        provider({ providerId: 9201, upstreamUrl: "http://127.0.0.1:1" }),
        TEST_SECRET
    );
    assertEqualsObj(
        models,
        [],
        "a sleeping inference host must not fail the listing"
    );
}

function main() {
    testOpenAiShape();
    testGeminiShape();
    testOtherShapes();

    testCachingAndUrl()
        .then(testUnreachableUpstream)
        .then(() => {
            console.log("All aiProviderModelDiscovery tests passed!");
        })
        .catch((error) => {
            console.error("Test failed:", error);
            process.exit(1);
        });
}

main();
