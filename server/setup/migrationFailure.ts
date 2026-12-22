// How the migration scripts end after a failure.
//
// The container start command is `node dist/migrations.mjs && node
// dist/server.mjs`, so the migration script's exit code decides whether the
// server starts. A failed migration must therefore always exit non-zero:
// starting the server on a half-migrated database is worse than not starting.
//
// How soon it exits depends on the error:
//  - The database could not be reached (refused, reset, timed out, shutting
//    down, ...). Retrying later can succeed, so exit right away and let the
//    container's restart policy try again once the database is back.
//  - Anything else (a migration script or the schema itself failed). Restarting
//    will fail the same way, and on SQLite every attempt copies the database
//    to a new backup first, so wait before exiting to keep a restart loop from
//    filling the disk.

// Node socket and DNS errors that mean "could not reach the database".
const NETWORK_ERROR_CODES = new Set([
    "ECONNREFUSED",
    "ECONNRESET",
    "ECONNABORTED",
    "ETIMEDOUT",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "ENOTFOUND",
    "EAI_AGAIN",
    "EPIPE"
]);

// PostgreSQL SQLSTATEs for a server that is shutting down or not accepting
// connections yet. Class 08 (connection exception) is matched separately.
const PG_UNAVAILABLE_CODES = new Set([
    "57P01", // admin_shutdown
    "57P02", // crash_shutdown
    "57P03" // cannot_connect_now ("the database system is starting up")
]);

const CONNECTION_MESSAGES = [
    "connection terminated",
    "connection timeout",
    "timeout exceeded when trying to connect"
];

/**
 * True when `error` (or any error in its `cause` chain, or inside an
 * AggregateError) means the database could not be reached, as opposed to a
 * query or migration that ran and failed.
 */
export function isDatabaseUnreachable(error: unknown): boolean {
    const seen = new Set<unknown>();
    const queue: unknown[] = [error];
    while (queue.length > 0) {
        const current = queue.shift();
        if (!current || typeof current !== "object" || seen.has(current)) {
            continue;
        }
        seen.add(current);

        const { code, message, cause, errors } = current as {
            code?: unknown;
            message?: unknown;
            cause?: unknown;
            errors?: unknown;
        };
        if (typeof code === "string") {
            if (NETWORK_ERROR_CODES.has(code)) return true;
            if (PG_UNAVAILABLE_CODES.has(code)) return true;
            if (/^08[0-9A-Z]{3}$/.test(code)) return true;
        }
        if (typeof message === "string") {
            const lower = message.toLowerCase();
            if (CONNECTION_MESSAGES.some((m) => lower.includes(m))) {
                return true;
            }
        }
        queue.push(cause);
        if (Array.isArray(errors)) queue.push(...errors);
    }
    return false;
}

// How long to wait before exiting after a migration failure that a restart
// will not fix.
export const FAILED_MIGRATION_EXIT_DELAY_MS = 1000 * 60 * 60 * 24;

type ExitDeps = {
    exit: (code: number) => void;
    sleep: (ms: number) => Promise<void>;
    log: (...args: unknown[]) => void;
};

const defaultDeps: ExitDeps = {
    exit: (code) => process.exit(code),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (...args) => console.error(...args)
};

/**
 * End the migration script after `error`. Never returns normally outside
 * tests: it exits the process with code 1, right away if the database was
 * unreachable, otherwise after {@link FAILED_MIGRATION_EXIT_DELAY_MS}.
 */
export async function exitAfterMigrationFailure(
    error: unknown,
    deps: ExitDeps = defaultDeps
): Promise<void> {
    if (isDatabaseUnreachable(error)) {
        deps.log(
            "Could not reach the database. Exiting so the server can be restarted once it is available."
        );
        deps.exit(1);
        return;
    }

    deps.log(
        `Migrations failed. Waiting ${Math.round(
            FAILED_MIGRATION_EXIT_DELAY_MS / 3_600_000
        )} hours before exiting so a restart loop does not repeat the failed ` +
            `migration. Fix the cause and restart the container to retry now.`
    );
    await deps.sleep(FAILED_MIGRATION_EXIT_DELAY_MS);
    deps.exit(1);
}
