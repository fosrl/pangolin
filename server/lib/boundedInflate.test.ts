import { test } from "node:test";
import assert from "node:assert/strict";
import zlib from "zlib";
import {
    decodeDeviceFrame,
    inflateBase64,
    MAX_INFLATED_BYTES
} from "./boundedInflate";

const message = JSON.stringify({ type: "newt/ping", data: { name: "café" } });
const tooLarge = { code: "ERR_BUFFER_TOO_LARGE" };

test("reads text and gzipped frames", () => {
    assert.equal(decodeDeviceFrame(Buffer.from(message), false), message);
    assert.equal(decodeDeviceFrame(zlib.gzipSync(message), true), message);
});

test("refuses a frame that expands past the limit", () => {
    const atLimit = zlib.gzipSync(Buffer.alloc(MAX_INFLATED_BYTES, "a"));
    assert.equal(decodeDeviceFrame(atLimit, true).length, MAX_INFLATED_BYTES);

    const bomb = zlib.gzipSync(Buffer.alloc(MAX_INFLATED_BYTES + 1, "a"));
    assert.ok(bomb.length < 100_000);
    assert.throws(() => decodeDeviceFrame(bomb, true), tooLarge);
});

test("refuses a log payload that expands past the limit", async () => {
    const payload = zlib.deflateSync(message).toString("base64");
    assert.equal(await inflateBase64(payload), message);

    const bomb = zlib.deflateSync(Buffer.alloc(MAX_INFLATED_BYTES + 1, "a"));
    await assert.rejects(inflateBase64(bomb.toString("base64")), tooLarge);
});
