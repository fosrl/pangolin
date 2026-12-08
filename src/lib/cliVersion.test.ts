import { test } from "node:test";
import assert from "node:assert/strict";
import { CLI_VERSION } from "@cli/version";
import { APP_VERSION } from "@server/lib/consts";

test("pangctl reports the build-injected application version", () => {
    assert.equal(CLI_VERSION, APP_VERSION);
    assert.match(
        CLI_VERSION,
        /^\d+\.\d+\.\d+/,
        "CLI version should be a concrete version, not the 0.0.0 package placeholder"
    );
});
