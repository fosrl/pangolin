import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { sendToExitNode } from "./exitNodeComms";

// A Gerbil that accepts the connection but never answers. Without a request
// timeout sendToExitNode never settles; the test timeout catches that.
async function startSilentServer(): Promise<{
    server: Server;
    port: number;
    close: () => Promise<void>;
}> {
    const sockets = new Set<Socket>();
    const server = createServer(() => {});
    server.on("connection", (s) => sockets.add(s));
    await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve)
    );
    return {
        server,
        port: (server.address() as AddressInfo).port,
        close: async () => {
            sockets.forEach((s) => s.destroy());
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    };
}

test(
    "requests to an unresponsive exit node time out",
    { timeout: 5000 },
    async (t) => {
        const silent = await startSilentServer();
        t.after(silent.close);

        const exitNode = {
            exitNodeId: 1,
            reachableAt: `http://127.0.0.1:${silent.port}`
        } as any;

        for (const method of ["POST", "DELETE", "GET", "PUT"] as const) {
            await assert.rejects(
                sendToExitNode(exitNode, {
                    localPath: "/peer",
                    method,
                    data:
                        method === "POST" || method === "PUT"
                            ? { a: 1 }
                            : undefined,
                    timeoutMs: 200
                }),
                { code: "ECONNABORTED" },
                `${method} must time out`
            );
        }
    }
);
