import { test } from "node:test";
import assert from "node:assert/strict";
import { filterRecipients, getRecipientType } from "./recipients";

test("reads the recipient from the message type", () => {
    assert.equal(getRecipientType("newt/wg/connect"), "newt");
    assert.equal(getRecipientType("olm/sync"), "olm");
    assert.equal(
        getRecipientType("remoteExitNode/terminate"),
        "remoteExitNode"
    );
    assert.equal(getRecipientType("pong"), undefined);
    assert.equal(getRecipientType("newtish/x"), undefined);
});

test("an olm sharing a newt's ID doesn't get the newt's messages", () => {
    const newt = { clientType: "newt" as const };
    const olm = { clientType: "olm" as const };
    assert.deepEqual(filterRecipients([newt, olm], "newt/wg/connect"), [newt]);
    assert.deepEqual(filterRecipients([newt, olm], "olm/sync"), [olm]);
    assert.deepEqual(filterRecipients([olm], "newt/wg/connect"), []);
    assert.deepEqual(filterRecipients([newt, olm], "pong"), [newt, olm]);
});
