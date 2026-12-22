import config from "@server/lib/config";
import { Pool, PoolClient, PoolConfig } from "pg";

export function createPoolConfig(
    connectionString: string,
    maxConnections: number,
    idleTimeoutMs: number,
    connectionTimeoutMs: number,
    queryTimeoutMs?: number
): PoolConfig {
    return {
        connectionString,
        max: maxConnections,
        idleTimeoutMillis: idleTimeoutMs,
        connectionTimeoutMillis: connectionTimeoutMs,
        // Client-side: fails a query that gets no reply in time, even when
        // the server never sees it (a hung network path). statement_timeout
        // cannot do that. undefined: no timeout.
        query_timeout: queryTimeoutMs,
        // TCP keepalive to prevent silent connection drops by NAT gateways,
        // load balancers, and other intermediate network devices (e.g. AWS
        // NAT Gateway drops idle TCP connections after ~350s)
        keepAlive: true,
        keepAliveInitialDelayMillis: 10000, // send first keepalive after 10s of idle
        // Allow connections to be released and recreated more aggressively
        // to avoid stale connections building up
        allowExitOnIdle: false
    };
}

const QUERY_READ_TIMEOUT = "Query read timeout";

// pg's query_timeout fails the query but leaves its connection open, still
// waiting for the reply. pool.query() then discards the client, but a
// transaction (drizzle releases it without the error) would hand it back to
// the pool: hung, or idle in an open transaction once a slow reply arrives.
// End the client instead, so any rollback fails at once and the pool drops
// it. end() (not destroying the socket) so no 'error' event is emitted on a
// checked-out client with no listener.
function endClientOnQueryTimeout(client: PoolClient, label: string): void {
    const query = client.query.bind(client) as (...args: any[]) => any;
    const onError = (err: unknown) => {
        if (err instanceof Error && err.message === QUERY_READ_TIMEOUT) {
            console.warn(
                `Query timed out on ${label} database client; closing its connection`
            );
            client.end().catch(() => {});
        }
    };
    (client as any).query = (...args: any[]) => {
        const last = args[args.length - 1];
        if (typeof last === "function") {
            args[args.length - 1] = (err: unknown, res: unknown) => {
                if (err) onError(err);
                last(err, res);
            };
            return query(...args);
        }
        const result = query(...args);
        if (result && typeof result.then === "function") {
            return result.catch((err: unknown) => {
                onError(err);
                throw err;
            });
        }
        return result;
    };
}

export function attachPoolErrorHandlers(
    pool: Pool,
    label: string,
    queryTimeoutMs?: number,
    sessionSettings = true
): void {
    pool.on("error", (err) => {
        // This catches errors on idle clients in the pool. Without this
        // handler an unexpected disconnect would crash the process.
        console.error(
            `Unexpected error on idle ${label} database client: ${err.message}`
        );
    });

    pool.on("connect", (client) => {
        // pg-pool only listens for errors while a client is idle: it removes
        // its listener when the client is checked out. A checked-out client
        // (e.g. in a transaction) whose connection resets then emits 'error'
        // with no listener, and Node treats that as an uncaught exception
        // and the process exits. The query in flight still rejects on its
        // own, and the pool drops the broken client when it is released.
        client.on("error", (err) => {
            console.error(`Error on ${label} database client: ${err.message}`);
        });

        if (queryTimeoutMs) {
            endClientOnQueryTimeout(client, label);
        }

        // Off when the server side applies these itself, e.g. an RDS Proxy
        // InitQuery: there a session-level SET pins the client to one
        // database connection for its whole life, so the proxy cannot share
        // connections and every pool slot costs a database connection.
        if (!sessionSettings) {
            return;
        }

        // Set a statement timeout on every new connection so a single slow
        // query can't block the pool forever
        client.query("SET statement_timeout = '30s'").catch((err: Error) => {
            console.warn(
                `Failed to set statement_timeout on ${label} client: ${err.message}`
            );
        });

        // Disable JIT compilation for this connection. Our hot-path queries
        // (e.g. resource-by-domain lookups) join many tables but only ever
        // return a handful of rows. When planner row estimates drift (e.g.
        // due to autovacuum lag under write-heavy load), Postgres decides
        // these plans are expensive enough to JIT-compile, which can add
        // multiple seconds of pure compilation overhead per query and
        // saturate the connection pool. JIT never pays off for these
        // short-lived OLTP queries, so it's disabled outright rather than
        // relying on statistics staying fresh.
        //
        // Set via a runtime SET command rather than the `options: "-c
        // jit=off"` startup parameter: connections in SaaS mode go through
        // a pooler (e.g. PgBouncer) that rejects arbitrary startup packet
        // options with a protocol_violation (08P01) error.
        //
        // JIT is disabled by default; set `postgres.pool.jit_mode: true` to
        // keep it enabled.
        // Checked against `true` so installs configured only through
        // POSTGRES_CONNECTION_STRING (no `postgres` block in the config
        // file) still get JIT disabled.
        if (config.getRawConfig().postgres?.pool.jit_mode !== true) {
            client.query("SET jit = off").catch((err: Error) => {
                console.warn(
                    `Failed to set jit=off on ${label} client: ${err.message}`
                );
            });
        }
    });
}

export function createPool(
    connectionString: string,
    maxConnections: number,
    idleTimeoutMs: number,
    connectionTimeoutMs: number,
    label: string,
    queryTimeoutMs?: number,
    sessionSettings = true
): Pool {
    const pool = new Pool(
        createPoolConfig(
            connectionString,
            maxConnections,
            idleTimeoutMs,
            connectionTimeoutMs,
            queryTimeoutMs
        )
    );
    attachPoolErrorHandlers(pool, label, queryTimeoutMs, sessionSettings);
    return pool;
}
