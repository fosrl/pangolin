import type { NextFunction, Request, Response } from "express";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    EXPIRED_CA_PEM,
    FUTURE_CA_PEM,
    LEAF_CERT_PEM,
    VALID_CA_PEM
} from "../../../test/fixtures/upstreamCaCertificates";
import {
    createUpstreamCaHandlers,
    type UpstreamCaStore
} from "./upstreamCaHandlers";

type Handler = ReturnType<
    typeof createUpstreamCaHandlers
>["getResourceUpstreamCa"];

type CallResult = {
    status?: number;
    body?: {
        data: { certificatePem: string | null };
        success: boolean;
    };
    error?: { status: number; message: string };
};

// Exercise the real Express handlers, with only their database operations
// replaced by an in-memory store. No app, credentials, or test DB required.
async function call(
    handler: Handler,
    resourceId: string,
    body?: unknown
): Promise<CallResult> {
    const result: CallResult = {};
    const req = { params: { resourceId }, body } as unknown as Request;
    const res = {
        status(code: number) {
            result.status = code;
            return this;
        },
        send(payload: CallResult["body"]) {
            result.body = payload;
            return this;
        }
    } as unknown as Response;
    const next: NextFunction = (error?: any) => {
        result.error = error;
    };
    await handler(req, res, next);
    return result;
}

function createFixture() {
    const modes = new Map<number, string>([
        [1, "http"],
        [2, "tcp"],
        [3, "udp"]
    ]);
    const certificates = new Map<number, string>();
    const state = {
        writes: 0,
        removals: 0,
        logCount: 0,
        failNextRead: false
    };

    const store: UpstreamCaStore = {
        async getResourceMode(resourceId) {
            if (state.failNextRead) {
                state.failNextRead = false;
                throw new Error("Simulated database failure");
            }
            return modes.get(resourceId) ?? null;
        },
        async getCertificate(resourceId) {
            return certificates.get(resourceId) ?? null;
        },
        async saveCertificate(resourceId, certificatePem) {
            state.writes++;
            certificates.set(resourceId, certificatePem);
        },
        async deleteCertificate(resourceId) {
            state.removals++;
            certificates.delete(resourceId);
        }
    };

    const handlers = createUpstreamCaHandlers(store, () => state.logCount++);

    return { handlers, certificates, state };
}

test("reads and stores an upstream CA", async () => {
    const { handlers, state } = createFixture();
    let result: CallResult;

    result = await call(handlers.getResourceUpstreamCa, "1");
    assert.equal(result.status, 200, "GET with no CA should succeed");
    assert.equal(
        result.body?.data.certificatePem,
        null,
        "GET should return null"
    );

    result = await call(handlers.putResourceUpstreamCa, "1", {
        certificatePem: VALID_CA_PEM
    });
    assert.equal(result.status, 200, "PUT of a valid CA should succeed");
    assert.equal(
        result.body?.data.certificatePem,
        VALID_CA_PEM,
        "PUT returns normalized CA"
    );
    assert.equal(state.writes, 1, "PUT must persist exactly once");

    result = await call(handlers.getResourceUpstreamCa, "1");
    assert.equal(
        result.body?.data.certificatePem,
        VALID_CA_PEM,
        "GET should read saved CA"
    );
});

test("replaces an existing CA without duplicate records", async () => {
    const { handlers, certificates } = createFixture();
    let result: CallResult;

    result = await call(handlers.putResourceUpstreamCa, "1", {
        certificatePem: VALID_CA_PEM
    });
    assert.equal(result.status, 200);

    // A second valid PUT is a replacement (no duplicate records).
    result = await call(handlers.putResourceUpstreamCa, "1", {
        certificatePem: `# CA bundle metadata\n${VALID_CA_PEM}`
    });
    assert.equal(result.status, 200, "Replacing a CA should succeed");
    assert.equal(
        certificates.size,
        1,
        "Replacement must not create another row"
    );
    assert.equal(
        certificates.get(1),
        VALID_CA_PEM,
        "Metadata should be stripped"
    );
});

test("rejects invalid PEM and preserves the existing CA", async () => {
    const { handlers, certificates, state } = createFixture();
    let result: CallResult;

    result = await call(handlers.putResourceUpstreamCa, "1", {
        certificatePem: VALID_CA_PEM
    });
    assert.equal(result.status, 200);

    for (const [label, pem] of [
        [
            "malformed X.509",
            "-----BEGIN CERTIFICATE-----\ninvalid\n-----END CERTIFICATE-----"
        ],
        ["leaf certificate", LEAF_CERT_PEM],
        [
            "private key",
            "-----BEGIN PRIVATE KEY-----\ninvalid\n-----END PRIVATE KEY-----"
        ]
    ] as const) {
        const previousWrites = state.writes;
        result = await call(handlers.putResourceUpstreamCa, "1", {
            certificatePem: pem
        });
        assert.equal(result.error?.status, 400, `${label}: expected HTTP 400`);
        assert.equal(
            state.writes,
            previousWrites,
            `${label}: no write may occur`
        );
        assert.equal(
            certificates.get(1),
            VALID_CA_PEM,
            `${label}: existing CA preserved`
        );
    }
});

test("stores expired and not-yet-valid CA certificates", async () => {
    const { handlers, certificates, state } = createFixture();
    let result: CallResult;

    // Certificate validity dates do not restrict CA storage.
    // TLS chain validation is delegated to Traefik.
    for (const [label, pem] of [
        ["expired CA", EXPIRED_CA_PEM],
        ["future CA", FUTURE_CA_PEM]
    ] as const) {
        const previousWrites = state.writes;
        result = await call(handlers.putResourceUpstreamCa, "1", {
            certificatePem: pem
        });
        assert.equal(result.status, 200, `${label}: expected HTTP 200`);
        assert.equal(
            result.body?.data.certificatePem,
            pem,
            `${label}: response must contain the CA`
        );
        assert.equal(
            certificates.get(1),
            pem,
            `${label}: CA must be persisted`
        );
        assert.equal(
            state.writes,
            previousWrites + 1,
            `${label}: exactly one write expected`
        );
    }
});

test("rejects invalid request bodies", async () => {
    const { handlers } = createFixture();
    let result: CallResult;

    for (const badBody of [
        {},
        { certificatePem: "" },
        { certificatePem: 12 }
    ]) {
        result = await call(handlers.putResourceUpstreamCa, "1", badBody);
        assert.equal(
            result.error?.status,
            400,
            "Invalid PUT body should be rejected"
        );
    }
});

test("rejects invalid resource IDs", async () => {
    const { handlers } = createFixture();
    let result: CallResult;

    for (const badId of ["0", "not-a-number"]) {
        result = await call(handlers.getResourceUpstreamCa, badId);
        assert.equal(
            result.error?.status,
            400,
            "Invalid resource ID should be rejected"
        );
    }
});

test("rejects CA operations on non-HTTP resources", async () => {
    const { handlers } = createFixture();
    let result: CallResult;

    for (const resourceId of ["2", "3"]) {
        for (const handler of [
            handlers.getResourceUpstreamCa,
            handlers.putResourceUpstreamCa,
            handlers.deleteResourceUpstreamCa
        ]) {
            result = await call(handler, resourceId, {
                certificatePem: VALID_CA_PEM
            });
            assert.equal(
                result.error?.status,
                400,
                "Non-HTTP resource must be rejected"
            );
        }
    }
});

test("returns 404 for missing resources", async () => {
    const { handlers } = createFixture();
    let result: CallResult;

    for (const handler of [
        handlers.getResourceUpstreamCa,
        handlers.putResourceUpstreamCa,
        handlers.deleteResourceUpstreamCa
    ]) {
        result = await call(handler, "999", { certificatePem: VALID_CA_PEM });
        assert.equal(
            result.error?.status,
            404,
            "Missing resource should return HTTP 404"
        );
    }
});

test("deletes CA certificates idempotently", async () => {
    const { handlers, state } = createFixture();
    let result: CallResult;

    result = await call(handlers.putResourceUpstreamCa, "1", {
        certificatePem: VALID_CA_PEM
    });
    assert.equal(result.status, 200);

    const writesBeforeDelete = state.writes;
    result = await call(handlers.deleteResourceUpstreamCa, "1");
    assert.equal(result.status, 200, "DELETE should succeed");
    assert.equal(result.body?.data.certificatePem, null, "DELETE returns null");
    result = await call(handlers.deleteResourceUpstreamCa, "1");
    assert.equal(result.status, 200, "DELETE should be idempotent");
    assert.equal(state.removals, 2, "Both DELETE operations are safe");
    assert.equal(
        state.writes,
        writesBeforeDelete,
        "DELETE must not write CA data"
    );
    result = await call(handlers.getResourceUpstreamCa, "1");
    assert.equal(
        result.body?.data.certificatePem,
        null,
        "GET after DELETE returns null"
    );
});

test("returns and logs unexpected database failures", async () => {
    const { handlers, state } = createFixture();
    let result: CallResult;

    state.failNextRead = true;
    result = await call(handlers.getResourceUpstreamCa, "1");
    assert.equal(
        result.error?.status,
        500,
        "Database failures should become HTTP 500"
    );
    assert.equal(state.logCount, 1, "Unexpected failures should be logged");
});
