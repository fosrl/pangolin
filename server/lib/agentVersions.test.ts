import { getNewtVersionUpdate, getOlmVersionUpdate } from "./agentVersions";
import { test } from "node:test";
import assert from "node:assert/strict";

const stale = { version: "1.19.0", agent: "newt", agentVersion: "1.19.0" };

test("newt: an upgraded newt updates the stored version", () => {
    assert.deepEqual(
        getNewtVersionUpdate(stale, {
            newtVersion: "1.20.0",
            agent: "newt",
            agentVersion: "1.20.0"
        }),
        { version: "1.20.0", agentVersion: "1.20.0" }
    );
});

test("newt: plain newt without agentVersion uses newtVersion", () => {
    assert.deepEqual(
        getNewtVersionUpdate(stale, { newtVersion: "1.20.0", agent: "newt" }),
        { version: "1.20.0", agentVersion: "1.20.0" }
    );
});

test("newt: an embedding agent keeps its own agentVersion", () => {
    assert.deepEqual(
        getNewtVersionUpdate(stale, {
            newtVersion: "1.20.0",
            agent: "pangolin-cli",
            agentVersion: "0.23.0"
        }),
        { version: "1.20.0", agent: "pangolin-cli", agentVersion: "0.23.0" }
    );
});

test("newt: nothing to write when the versions match", () => {
    assert.equal(
        getNewtVersionUpdate(stale, {
            newtVersion: "1.19.0",
            agent: "newt",
            agentVersion: "1.19.0"
        }),
        null
    );
});

test("newt: a register with only a public key clears nothing", () => {
    assert.equal(getNewtVersionUpdate(stale, {}), null);
});

test("newt: first report on a newt with no stored version", () => {
    assert.deepEqual(
        getNewtVersionUpdate(
            { version: null, agent: null, agentVersion: null },
            { newtVersion: "1.20.0", agent: "newt" }
        ),
        { version: "1.20.0", agent: "newt", agentVersion: "1.20.0" }
    );
});

test("olm: an upgraded client updates the stored versions", () => {
    assert.deepEqual(
        getOlmVersionUpdate(
            { version: "1.4.0", agent: "pangolin-cli", agentVersion: "0.21.0" },
            {
                olmVersion: "1.5.0",
                olmAgent: "pangolin-cli",
                agentVersion: "0.23.0"
            }
        ),
        { version: "1.5.0", agentVersion: "0.23.0" }
    );
});

test("olm: clients without agentVersion report the app version in olmVersion", () => {
    assert.deepEqual(
        getOlmVersionUpdate(
            { version: "1.2.0", agent: null, agentVersion: "1.2.0" },
            { olmVersion: "1.3.0" }
        ),
        { version: "1.3.0", agentVersion: "1.3.0" }
    );
});

test("olm: missing fields are not cleared", () => {
    assert.equal(
        getOlmVersionUpdate(
            { version: "1.5.0", agent: "olm", agentVersion: "1.5.0" },
            {}
        ),
        null
    );
});
