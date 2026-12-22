/**
 * Opens the MCP Inspector on this dev server's MCP endpoint.
 *
 *   npm run mcp:inspect                 all tools
 *   npm run mcp:inspect -- --readonly   read-only connection
 *   npm run mcp:inspect -- --no-generic without the generic API tools
 *
 * Needs `npm run dev` running. Uses PANGOLIN_API_KEY ("<id>.<secret>") when
 * set. Otherwise it creates a root API key with every action in the dev
 * database once, and keeps it in config/.mcp-inspector-key for later runs.
 * Dev databases only.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import moment from "moment";
import { eq } from "drizzle-orm";
import { actions, apiKeyActions, apiKeys, db } from "@server/db";
import { hashPassword, verifyPassword } from "@server/auth/password";
import {
    generateId,
    generateIdFromEntropySize
} from "@server/auth/sessions/app";
import config from "@server/lib/config";

const INSPECTOR = "@modelcontextprotocol/inspector@2.20.0";
const KEY_FILE = path.join(process.cwd(), "config", ".mcp-inspector-key");
const KEY_NAME = "MCP Inspector (dev)";

async function savedKeyWorks(key: string): Promise<boolean> {
    const [id, secret] = key.split(".");
    if (!id || !secret) return false;
    const [row] = await db
        .select()
        .from(apiKeys)
        .where(eq(apiKeys.apiKeyId, id))
        .limit(1);
    return !!row && (await verifyPassword(secret, row.apiKeyHash));
}

async function createKey(): Promise<string> {
    const apiKeyId = generateId(15);
    const secret = generateIdFromEntropySize(25);
    const allActions = await db
        .select({ actionId: actions.actionId })
        .from(actions);

    await db.transaction(async (trx) => {
        await trx.insert(apiKeys).values({
            apiKeyId,
            name: KEY_NAME,
            apiKeyHash: await hashPassword(secret),
            lastChars: secret.slice(-4),
            createdAt: moment().toISOString(),
            isRoot: true
        });
        if (allActions.length) {
            await trx
                .insert(apiKeyActions)
                .values(allActions.map((a) => ({ apiKeyId, ...a })));
        }
    });

    const key = `${apiKeyId}.${secret}`;
    fs.writeFileSync(KEY_FILE, key + "\n", { mode: 0o600 });
    console.log(`Created root API key "${KEY_NAME}" (${apiKeyId}).`);
    return key;
}

async function apiKey(): Promise<string> {
    if (process.env.PANGOLIN_API_KEY) return process.env.PANGOLIN_API_KEY;
    if (fs.existsSync(KEY_FILE)) {
        const saved = fs.readFileSync(KEY_FILE, "utf8").trim();
        if (await savedKeyWorks(saved)) return saved;
    }
    return createKey();
}

async function main() {
    const raw = config.getRawConfig();
    if (!raw.flags?.enable_integration_api) {
        throw new Error("Turn on flags.enable_integration_api in config.yml.");
    }
    if (!raw.mcp.enabled) {
        throw new Error("mcp.enabled is false in config.yml.");
    }

    const args = process.argv.slice(2);
    const query = new URLSearchParams();
    if (args.includes("--readonly")) query.set("readonly", "true");
    if (args.includes("--no-generic")) query.set("generic", "false");

    const port = raw.server.integration_port;
    const url = `http://localhost:${port}/v1/mcp${query.size ? `?${query}` : ""}`;
    const key = await apiKey();

    console.log(`MCP endpoint: ${url}`);
    const child = spawn(
        "npx",
        [
            "-y",
            INSPECTOR,
            "--web",
            "--transport",
            "http",
            "--server-url",
            url,
            "--header",
            `Authorization: Bearer ${key}`
        ],
        { stdio: "inherit" }
    );
    child.on("exit", (code) => process.exit(code ?? 0));
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
        process.on(signal, () => child.kill(signal));
    }
}

main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
});
