import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { createPool } from "./poolConfig";

// A Postgres server that accepts any login and then never answers a query
// except SET (sent on every new connection) and BEGIN, like a database whose replies stop arriving through a hung
// network path. A query containing "reset" resets the connection instead.
// Speaks just enough of the wire protocol for node-postgres.
function startSilentServer(): Promise<{
    port: number;
    queries: string[];
    close: () => void;
}> {
    const sockets = new Set<net.Socket>();
    const queries: string[] = [];
    const msg = (type: string, body: Buffer) => {
        const head = Buffer.alloc(5);
        head.write(type, 0);
        head.writeInt32BE(body.length + 4, 1);
        return Buffer.concat([head, body]);
    };
    const authOk = msg("R", Buffer.from([0, 0, 0, 0]));
    const ready = msg("Z", Buffer.from("I"));
    const complete = (tag: string, status: string) =>
        Buffer.concat([
            msg("C", Buffer.from(`${tag}\0`)),
            msg("Z", Buffer.from(status))
        ]);

    const server = net.createServer((socket) => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
        socket.on("error", () => {});
        let buf = Buffer.alloc(0);
        let started = false;
        socket.on("data", (chunk) => {
            buf = Buffer.concat([buf, chunk as Buffer]);
            for (;;) {
                if (!started) {
                    if (buf.length < 4) return;
                    const len = buf.readInt32BE(0);
                    if (buf.length < len) return;
                    buf = buf.subarray(len);
                    started = true;
                    socket.write(Buffer.concat([authOk, ready]));
                    continue;
                }
                if (buf.length < 5) return;
                const type = String.fromCharCode(buf[0]);
                const len = buf.readInt32BE(1);
                if (buf.length < len + 1) return;
                const body = buf.subarray(5, len + 1).toString();
                buf = buf.subarray(len + 1);
                if (type === "Q") queries.push(body.replace(/\0$/, ""));
                if (type === "Q" && /reset/i.test(body)) {
                    socket.resetAndDestroy();
                    return;
                }
                if (type === "Q" && /^set /i.test(body)) {
                    socket.write(complete("SET", "I"));
                } else if (type === "Q" && /^begin/i.test(body)) {
                    socket.write(complete("BEGIN", "T"));
                }
                // Anything else: no reply, ever.
            }
        });
    });
    return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address() as net.AddressInfo;
            resolve({
                port,
                queries,
                close: () => {
                    for (const s of sockets) s.destroy();
                    server.close();
                }
            });
        });
    });
}

describe("createPool", () => {
    let server: Awaited<ReturnType<typeof startSilentServer>>;
    const pools: ReturnType<typeof createPool>[] = [];
    const pool = (queryTimeoutMs?: number, sessionSettings = true) => {
        const p = createPool(
            `postgres://u:p@127.0.0.1:${server.port}/db`,
            2,
            30000,
            2000,
            "test",
            queryTimeoutMs,
            sessionSettings
        );
        pools.push(p);
        return p;
    };

    before(async () => {
        server = await startSilentServer();
    });
    after(async () => {
        // Close the server first: a pool with a query still waiting would
        // otherwise never finish ending.
        server.close();
        await Promise.all(pools.map((p) => p.end().catch(() => {})));
    });

    it("fails a query with no reply and drops its connection", async () => {
        const p = pool(300);
        const started = Date.now();
        await assert.rejects(p.query("select 1"), /Query read timeout/);
        assert.ok(Date.now() - started < 2000);
        // Let the pool finish removing the client.
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(p.totalCount, 0);
    });

    it("does not hand a timed-out transaction client back to the pool", async () => {
        const p = pool(300);
        const client = await p.connect();
        await client.query("begin");
        await assert.rejects(client.query("select 1"), /Query read timeout/);
        // What drizzle does next: roll back, then release without the error.
        // The rollback must fail at once instead of waiting behind the hung
        // query, and the client must not stay in the pool.
        const rollback = await Promise.race([
            client.query("rollback").then(
                () => "answered",
                () => "failed"
            ),
            new Promise((r) => setTimeout(() => r("waiting"), 150))
        ]);
        assert.equal(rollback, "failed");
        client.release();
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(p.totalCount, 0);
    });

    it("survives a connection reset on a checked-out client", async () => {
        const p = pool(undefined);
        const client = await p.connect();
        await client.query("begin");
        // Without a listener on the client this 'error' is uncaught and
        // takes the process (and the test run) down.
        await assert.rejects(client.query("select 'reset'"));
        await new Promise((r) => setTimeout(r, 50));
        client.release();
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(p.totalCount, 0);
    });

    it("leaves queries alone when no timeout is configured", async () => {
        const p = pool(undefined);
        const result = await Promise.race([
            p.query("select 1").then(
                () => "answered",
                () => "failed"
            ),
            new Promise((r) => setTimeout(() => r("waiting"), 600))
        ]);
        assert.equal(result, "waiting");
    });

    it("sends no session SETs when session settings are off", async () => {
        const sets = () =>
            server.queries.filter((q) => /^set /i.test(q)).length;
        const settle = () => new Promise((r) => setTimeout(r, 50));

        const start = sets();
        const off = await pool(300, false).connect();
        await off.query("begin");
        off.release();
        await settle();
        assert.equal(sets(), start);

        const on = await pool(300, true).connect();
        await on.query("begin");
        on.release();
        await settle();
        assert.equal(sets(), start + 2); // statement_timeout and jit
    });
});
