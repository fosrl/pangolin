import { test } from "node:test";
import assert from "node:assert/strict";
import { getRequestRoleIds } from "./requestParams";

test("a single role ID doesn't hide the ones in the body", () => {
    // GHSA-xhx5: ?roleId=<own role> once kept body.roleIds from being checked
    assert.deepEqual(
        getRequestRoleIds({
            params: { roleId: "1" },
            query: { roleId: "2" },
            body: { roleId: 3, roleIds: [4, 5, 1] }
        }),
        [1, 3, 2, 4, 5]
    );
    assert.deepEqual(getRequestRoleIds({ body: { roleIds: [7, 7] } }), [7]);
    assert.deepEqual(
        getRequestRoleIds({ params: {}, body: {}, query: {} }),
        []
    );
    assert.deepEqual(getRequestRoleIds({}), []);
});

test("an invalid role ID anywhere is refused", () => {
    for (const req of [
        { query: { roleId: "1e2" } },
        { query: { roleId: ["1", "2"] } },
        { body: { roleIds: [1, "x"] } },
        { body: { roleIds: "12" } },
        { params: { roleId: "1" }, body: { roleIds: [1, 2.5] } }
    ]) {
        assert.equal(getRequestRoleIds(req), null);
    }
});
