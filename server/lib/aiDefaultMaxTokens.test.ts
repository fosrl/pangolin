import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { resolveDefaultMaxTokens } from "@server/lib/aiDefaultMaxTokens";

const base = {
    modelDefault: null,
    catalogLimit: null,
    stream: true,
    fallback: 4096,
    nonStreamingCap: 32000
};

describe("resolveDefaultMaxTokens", () => {
    test("a model row's default wins, even above the non-streaming cap", () => {
        assert.equal(
            resolveDefaultMaxTokens({
                ...base,
                modelDefault: 50000,
                catalogLimit: 128000,
                stream: false
            }),
            50000
        );
    });

    test("streaming requests get the catalog's full output limit", () => {
        assert.equal(
            resolveDefaultMaxTokens({ ...base, catalogLimit: 128000 }),
            128000
        );
    });

    test("non-streaming requests are capped", () => {
        assert.equal(
            resolveDefaultMaxTokens({
                ...base,
                catalogLimit: 128000,
                stream: false
            }),
            32000
        );
        assert.equal(
            resolveDefaultMaxTokens({
                ...base,
                catalogLimit: 4096,
                stream: false
            }),
            4096
        );
    });

    test("models the catalog doesn't know get the fallback", () => {
        assert.equal(resolveDefaultMaxTokens(base), 4096);
        assert.equal(
            resolveDefaultMaxTokens({ ...base, catalogLimit: 0 }),
            4096
        );
    });
});
