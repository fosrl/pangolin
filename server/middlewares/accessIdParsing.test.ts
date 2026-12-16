// Access checks and handlers parse the same ID separately. A check that reads
// `57.07e2` as 57 authorizes the caller's own object while the handler acts on
// object 5707, so every check must reject anything but a plain integer.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { verifyAiBudgetAccess } from "./verifyAiBudgetAccess";
import { verifyAiModelAccess } from "./verifyAiModelAccess";
import { verifyAiProviderAccess } from "./verifyAiProviderAccess";
import { verifyClientAccess } from "./verifyClientAccess";
import { verifyResourceAccess } from "./verifyResourceAccess";
import { verifyResourcePolicyAccess } from "./verifyResourcePolicyAccess";
import { verifyRoleAccess } from "./verifyRoleAccess";
import { verifySetResourceClients } from "./verifySetResourceClients";
import { verifySiteAccess } from "./verifySiteAccess";
import { verifySiteResourceAccess } from "./verifySiteResourceAccess";
import { verifyTargetAccess } from "./verifyTargetAccess";
import { verifyUserInRole } from "./verifyUserInRole";
import { verifyApiKeyAiBudgetAccess } from "./integration/verifyApiKeyAiBudgetAccess";
import { verifyApiKeyAiModelAccess } from "./integration/verifyApiKeyAiModelAccess";
import { verifyApiKeyAiProviderAccess } from "./integration/verifyApiKeyAiProviderAccess";
import { verifyApiKeyClientAccess } from "./integration/verifyApiKeyClientAccess";
import { verifyApiKeyIdpAccess } from "./integration/verifyApiKeyIdpAccess";
import { verifyApiKeyRedirectAccess } from "./integration/verifyApiKeyRedirectAccess";
import { verifyApiKeyResourceAccess } from "./integration/verifyApiKeyResourceAccess";
import { verifyApiKeyResourcePolicyAccess } from "./integration/verifyApiKeyResourcePolicyAccess";
import { verifyApiKeyRoleAccess } from "./integration/verifyApiKeyRoleAccess";
import { verifyApiKeySetResourceClients } from "./integration/verifyApiKeySetResourceClients";
import { verifyApiKeySiteAccess } from "./integration/verifyApiKeySiteAccess";
import { verifyApiKeySiteResourceAccess } from "./integration/verifyApiKeySiteResourceAccess";
import { verifyApiKeyTargetAccess } from "./integration/verifyApiKeyTargetAccess";

type Middleware = (req: any, res: Response, next: NextFunction) => unknown;

const checks: [string, Middleware][] = [
    ["budgetId", verifyAiBudgetAccess],
    ["modelId", verifyAiModelAccess],
    ["providerId", verifyAiProviderAccess],
    ["clientId", verifyClientAccess],
    ["resourceId", verifyResourceAccess],
    ["resourcePolicyId", verifyResourcePolicyAccess],
    ["roleId", verifyRoleAccess],
    ["clientId", verifySetResourceClients],
    ["siteId", verifySiteAccess],
    ["siteResourceId", verifySiteResourceAccess],
    ["targetId", verifyTargetAccess],
    ["roleId", verifyUserInRole],
    ["budgetId", verifyApiKeyAiBudgetAccess],
    ["modelId", verifyApiKeyAiModelAccess],
    ["providerId", verifyApiKeyAiProviderAccess],
    ["clientId", verifyApiKeyClientAccess],
    ["idpId", verifyApiKeyIdpAccess],
    ["redirectId", verifyApiKeyRedirectAccess],
    ["resourceId", verifyApiKeyResourceAccess],
    ["resourcePolicyId", verifyApiKeyResourcePolicyAccess],
    ["roleId", verifyApiKeyRoleAccess],
    ["clientId", verifyApiKeySetResourceClients],
    ["siteId", verifyApiKeySiteAccess],
    ["siteResourceId", verifyApiKeySiteResourceAccess],
    ["targetId", verifyApiKeyTargetAccess]
];

async function run(check: Middleware, param: string, value: string) {
    const req = {
        user: { userId: "test-user" },
        apiKey: { apiKeyId: "test-key", isRoot: false },
        userOrg: { userId: "test-user", orgId: "test-org" },
        apiKeyOrg: { apiKeyId: "test-key", orgId: "test-org" },
        orgPolicyAllowed: true,
        userOrgRoleIds: [1],
        params: { orgId: "test-org", [param]: value },
        body: {},
        query: {}
    } as unknown as Request;
    let nextArg: any = "next not called";
    await check(
        req,
        {} as Response,
        ((arg?: unknown) => {
            nextArg = arg;
        }) as NextFunction
    );
    return nextArg;
}

// `.1e3` is NaN to parseInt, which the role checks once took to mean "no role"
for (const value of ["1e2", ".1e3"]) {
    for (const [param, check] of checks) {
        test(`${check.name} rejects ${param} ${value}`, async () => {
            const error = await run(check, param, value);
            assert.equal(error?.status, 400);
        });
    }
}
