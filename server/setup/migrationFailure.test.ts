import { test } from "node:test";
import assert from "node:assert/strict";
import {
    exitAfterMigrationFailure,
    FAILED_MIGRATION_EXIT_DELAY_MS,
    isDatabaseUnreachable
} from "./migrationFailure";

// Errors shaped like the ones node-postgres, drizzle and Node itself raise.
function withCode(code: string, message = "boom"): Error {
    return Object.assign(new Error(message), { code });
}

// drizzle wraps driver errors: the driver error is the `cause`.
function wrapped(cause: unknown): Error {
    return new Error("Failed query: select ...", { cause });
}

test("socket errors mean the database is unreachable", () => {
    for (const code of [
        "ECONNREFUSED",
        "ECONNRESET",
        "ETIMEDOUT",
        "ENOTFOUND",
        "EAI_AGAIN"
    ]) {
        assert.equal(isDatabaseUnreachable(withCode(code)), true, code);
    }
});

test("PostgreSQL connection and startup states are unreachable", () => {
    assert.equal(isDatabaseUnreachable(withCode("08006")), true);
    assert.equal(isDatabaseUnreachable(withCode("08001")), true);
    assert.equal(
        isDatabaseUnreachable(
            withCode("57P03", "the database system is starting up")
        ),
        true
    );
    assert.equal(isDatabaseUnreachable(withCode("57P01")), true);
});

test("node-postgres connection messages without a code are unreachable", () => {
    assert.equal(
        isDatabaseUnreachable(new Error("Connection terminated unexpectedly")),
        true
    );
    assert.equal(
        isDatabaseUnreachable(
            new Error("timeout exceeded when trying to connect")
        ),
        true
    );
});

test("the cause chain and AggregateError are searched", () => {
    assert.equal(
        isDatabaseUnreachable(wrapped(withCode("ECONNREFUSED"))),
        true,
        "drizzle-wrapped refusal"
    );
    // Node reports a refused dual-stack connect as an AggregateError
    assert.equal(
        isDatabaseUnreachable(
            wrapped(
                new AggregateError(
                    [withCode("ECONNREFUSED"), withCode("ECONNREFUSED")],
                    ""
                )
            )
        ),
        true,
        "AggregateError of refusals"
    );
});

test("query and migration errors are not unreachable", () => {
    assert.equal(isDatabaseUnreachable(withCode("42P01")), false, "42P01");
    assert.equal(isDatabaseUnreachable(withCode("23505")), false, "23505");
    assert.equal(
        isDatabaseUnreachable(wrapped(withCode("42703"))),
        false,
        "wrapped 42703"
    );
    assert.equal(
        isDatabaseUnreachable(withCode("SQLITE_CONSTRAINT_UNIQUE")),
        false
    );
    assert.equal(isDatabaseUnreachable(new Error("syntax error")), false);
    assert.equal(isDatabaseUnreachable(undefined), false);
    assert.equal(isDatabaseUnreachable("ECONNREFUSED"), false);
});

test("a self-referencing cause does not loop forever", () => {
    const e: any = new Error("loop");
    e.cause = e;
    assert.equal(isDatabaseUnreachable(e), false);
});

function recorder() {
    const calls: string[] = [];
    return {
        calls,
        deps: {
            exit: (code: number) => {
                calls.push(`exit ${code}`);
            },
            sleep: async (ms: number) => {
                calls.push(`sleep ${ms}`);
            },
            log: () => {}
        }
    };
}

test("an unreachable database exits 1 right away", async () => {
    const { calls, deps } = recorder();
    await exitAfterMigrationFailure(wrapped(withCode("ECONNREFUSED")), deps);
    assert.deepEqual(calls, ["exit 1"]);
});

test("other failures wait, then exit 1 instead of returning", async () => {
    const { calls, deps } = recorder();
    await exitAfterMigrationFailure(withCode("42703"), deps);
    assert.deepEqual(calls, [
        `sleep ${FAILED_MIGRATION_EXIT_DELAY_MS}`,
        "exit 1"
    ]);
});
