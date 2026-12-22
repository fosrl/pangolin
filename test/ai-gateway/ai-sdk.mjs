#!/usr/bin/env node
// Runs the Vercel AI SDK against the Pangolin AI gateway: every AI SDK
// provider package (OpenAI Responses, OpenAI Chat, Anthropic, Google,
// Amazon Bedrock) against every enabled target model, with real AI SDK
// features: generateText, streamText, multi-step tool loops (the SDK runs the
// tool and sends the result back), structured output, and reasoning.
//
// Uses the same config.json as smoke.mjs (or --config <path>), including
// direct mode. Install its dependencies first: npm install in this folder
// (npm run test:ai-gateway:sdk does it for you).
//
//   node ai-sdk.mjs [--target <name>] [--client <name>] [--test <name>]
//                   [--concurrency 4] [--timeout 90]

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateText, streamText, tool, stepCountIs, Output } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { z } from "zod";

const here = dirname(fileURLToPath(import.meta.url));

function arg(name, fallback) {
    const i = process.argv.indexOf(`--${name}`);
    return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const config = JSON.parse(
    readFileSync(
        resolve(arg("config", resolve(here, "config.json"))),
        "utf8"
    )
);
const concurrency = Number(arg("concurrency", "4"));
const timeoutMs = Number(arg("timeout", "90")) * 1000;
const only = {
    target: arg("target"),
    client: arg("client"),
    test: arg("test")
};

function matches(filter, value) {
    return !filter || value.toLowerCase().includes(filter.toLowerCase());
}

// Where to send a target's requests, and any extra headers (direct mode).
function gatewayFor(target) {
    const direct = config.direct;
    if (direct?.enabled) {
        const headers = {
            "X-Pangolin-Ai-Gateway-Auth": direct.trustToken,
            "X-Pangolin-Ai-Gateway-Resource-Type":
                direct.resourceType || "resource",
            "p-host": target.host || direct.host
        };
        if (direct.virtualApiKeyId) {
            headers["Remote-Virtual-Api-Key-Id"] = direct.virtualApiKeyId;
        }
        return {
            url: direct.url.replace(/\/$/, ""),
            key: target.apiKey || config.apiKey || "direct",
            headers
        };
    }
    return {
        url: (target.gatewayUrl || config.gatewayUrl).replace(/\/$/, ""),
        key: target.apiKey || config.apiKey,
        headers: {}
    };
}

// One AI SDK model per provider package, all pointed at the gateway.
const CLIENTS = {
    "openai-responses": (gw, model) =>
        createOpenAI({
            baseURL: `${gw.url}/v1`,
            apiKey: gw.key,
            headers: gw.headers
        }).responses(model),
    "openai-chat": (gw, model) =>
        createOpenAI({
            baseURL: `${gw.url}/v1`,
            apiKey: gw.key,
            headers: gw.headers
        }).chat(model),
    anthropic: (gw, model) =>
        createAnthropic({
            baseURL: `${gw.url}/v1`,
            apiKey: gw.key,
            headers: gw.headers
        })(model),
    google: (gw, model) =>
        createGoogleGenerativeAI({
            baseURL: `${gw.url}/v1beta`,
            apiKey: gw.key,
            headers: gw.headers
        })(model),
    bedrock: (gw, model) =>
        createAmazonBedrock({
            baseURL: gw.url,
            region: "us-east-1",
            apiKey: gw.key,
            headers: gw.headers
        })(model)
};

const weatherTool = tool({
    description: "Get the current weather for a city.",
    inputSchema: z.object({ city: z.string().describe("City name") }),
    execute: async ({ city }) => ({
        city,
        temperatureC: 17,
        conditions: "light rain"
    })
});

const TOOL_PROMPT =
    "What's the weather in Paris right now? Use the tool, then answer in one sentence with the temperature.";

function check(condition, message) {
    if (!condition) throw new Error(message);
}

function usedTool(steps) {
    return steps.some((s) => s.toolCalls?.length > 0);
}

const TESTS = {
    text: async (model, signal) => {
        const r = await generateText({
            model,
            prompt: 'Repeat this word back exactly, with nothing else: "pong"',
            abortSignal: signal
        });
        check(/pong/i.test(r.text), `answer: ${r.text.slice(0, 120)}`);
        return `${r.usage.inputTokens ?? "?"} in / ${r.usage.outputTokens ?? "?"} out`;
    },
    "text-stream": async (model, signal) => {
        const r = streamText({
            model,
            prompt: "Count from 1 to 5, separated by commas.",
            abortSignal: signal
        });
        let text = "";
        let chunks = 0;
        for await (const delta of r.textStream) {
            text += delta;
            chunks++;
        }
        check(/1.*2.*3.*4.*5/s.test(text), `answer: ${text.slice(0, 120)}`);
        return `${chunks} chunks`;
    },
    tools: async (model, signal) => {
        const r = await generateText({
            model,
            prompt: TOOL_PROMPT,
            tools: { getWeather: weatherTool },
            stopWhen: stepCountIs(4),
            abortSignal: signal
        });
        check(usedTool(r.steps), "the model never called the tool");
        check(/17/.test(r.text), `final answer: ${r.text.slice(0, 160)}`);
        return `${r.steps.length} steps`;
    },
    "tools-stream": async (model, signal) => {
        const r = streamText({
            model,
            prompt: TOOL_PROMPT,
            tools: { getWeather: weatherTool },
            stopWhen: stepCountIs(4),
            abortSignal: signal
        });
        let text = "";
        for await (const delta of r.textStream) text += delta;
        const steps = await r.steps;
        check(usedTool(steps), "the model never called the tool");
        check(/17/.test(text), `final answer: ${text.slice(0, 160)}`);
        return `${steps.length} steps`;
    },
    object: async (model, signal) => {
        const r = await generateText({
            model,
            prompt: "Give the capital of France and its country.",
            output: Output.object({
                schema: z.object({ city: z.string(), country: z.string() })
            }),
            abortSignal: signal
        });
        const out = r.output;
        check(/paris/i.test(out?.city ?? ""), `object: ${JSON.stringify(out)}`);
        return JSON.stringify(out);
    },
    reasoning: async (model, signal) => {
        const r = await generateText({
            model,
            prompt: "What is 17 * 23? Answer with just the number.",
            reasoning: "low",
            abortSignal: signal
        });
        check(/391/.test(r.text), `answer: ${r.text.slice(0, 120)}`);
        const reasoned = r.reasoningText ? "reasoning returned" : "no reasoning text";
        return reasoned;
    },
    "reasoning-tools-stream": async (model, signal) => {
        // Reasoning plus a tool loop: thinking blocks / reasoning items /
        // thought signatures must survive the round trip into step 2.
        const r = streamText({
            model,
            prompt: TOOL_PROMPT,
            tools: { getWeather: weatherTool },
            stopWhen: stepCountIs(4),
            reasoning: "low",
            abortSignal: signal
        });
        let text = "";
        for await (const delta of r.textStream) text += delta;
        const steps = await r.steps;
        check(usedTool(steps), "the model never called the tool");
        check(/17/.test(text), `final answer: ${text.slice(0, 160)}`);
        return `${steps.length} steps`;
    }
};

function describeError(err) {
    const parts = [err?.message ?? String(err)];
    if (err?.statusCode) parts.unshift(`HTTP ${err.statusCode}`);
    if (err?.responseBody) parts.push(String(err.responseBody).slice(0, 300));
    let cause = err?.cause;
    while (cause && parts.length < 5) {
        parts.push(`cause: ${cause.message ?? cause}`);
        cause = cause.cause;
    }
    return parts.join(" | ").replace(/\s+/g, " ").slice(0, 600);
}

const targets = config.targets.filter(
    (t) => t.enabled !== false && matches(only.target, t.name)
);
const jobs = [];
for (const target of targets) {
    for (const client of Object.keys(CLIENTS)) {
        if (!matches(only.client, client)) continue;
        for (const test of Object.keys(TESTS)) {
            if (!matches(only.test, test)) continue;
            jobs.push({ target, client, test });
        }
    }
}

console.log(
    `AI SDK test: ${jobs.length} checks (${targets.length} targets x ${Object.keys(CLIENTS).filter((c) => matches(only.client, c)).length} clients x ${Object.keys(TESTS).filter((t) => matches(only.test, t)).length} tests)\n`
);

const results = [];
let next = 0;
async function worker() {
    while (next < jobs.length) {
        const job = jobs[next++];
        const label = `${job.target.name} | ${job.client} | ${job.test}`;
        const started = Date.now();
        try {
            const model = CLIENTS[job.client](gatewayFor(job.target), job.target.model);
            const note = await TESTS[job.test](model, AbortSignal.timeout(timeoutMs));
            const ms = Date.now() - started;
            console.log(`PASS  ${label}  (${ms}ms, ${note})`);
            results.push({ ...job, ok: true });
        } catch (err) {
            console.log(`FAIL  ${label}\n      ${describeError(err)}`);
            results.push({ ...job, ok: false });
        }
    }
}
await Promise.all(Array.from({ length: concurrency }, worker));

console.log("\nSummary (passed/run):\n");
const clients = Object.keys(CLIENTS).filter((c) => matches(only.client, c));
const width = Math.max(...targets.map((t) => t.name.length)) + 2;
console.log("".padEnd(width) + clients.map((c) => c.padEnd(18)).join(""));
for (const target of targets) {
    const cells = clients.map((c) => {
        const rs = results.filter((r) => r.target === target && r.client === c);
        return `${rs.filter((r) => r.ok).length}/${rs.length}`.padEnd(18);
    });
    console.log(target.name.padEnd(width) + cells.join(""));
}
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed} passed, ${results.length - passed} failed.`);
process.exitCode = passed === results.length ? 0 : 1;
