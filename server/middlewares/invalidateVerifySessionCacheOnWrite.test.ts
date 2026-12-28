import { test } from "node:test";
import assert from "node:assert/strict";
import type { Request } from "express";
import { writeScope } from "./invalidateVerifySessionCacheOnWrite";

const req = (fields: Partial<Request>) =>
    ({ originalUrl: "/api/v1/", ...fields }) as Request;
const user = { userId: "u1" } as Request["user"];
const apiKey = { apiKeyId: "k1" } as Request["apiKey"];

test("ignores unauthenticated writes", () => {
    assert.equal(writeScope(req({ originalUrl: "/api/v1/org/a/x" })), null);
});

test("uses the org the access middleware resolved", () => {
    assert.deepEqual(
        writeScope(
            req({ user, userOrg: { orgId: "a" } as Request["userOrg"] })
        ),
        { orgId: "a" }
    );
    assert.deepEqual(
        writeScope(
            req({ apiKey, apiKeyOrg: { orgId: "b" } as Request["apiKeyOrg"] })
        ),
        { orgId: "b" }
    );
});

test("takes the org or resource from the path for root keys", () => {
    assert.deepEqual(
        writeScope(req({ apiKey, originalUrl: "/v1/org/my%20org/roles" })),
        { orgId: "my org" }
    );
    assert.deepEqual(
        writeScope(req({ apiKey, originalUrl: "/v1/resource/42/rule" })),
        { resourceId: 42 }
    );
    assert.deepEqual(
        writeScope(req({ apiKey, originalUrl: "/v1/public-resource/7" })),
        { resourceId: 7 }
    );
    assert.equal(writeScope(req({ apiKey, originalUrl: "/v1/idp/3" })), null);
});

test("a user's write outside any org drops their own entries", () => {
    assert.deepEqual(writeScope(req({ user, originalUrl: "/api/v1/user" })), {
        userId: "u1"
    });
});
