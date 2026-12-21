/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import { createStore } from "#private/lib/rateLimitStore";
import { privateConfig } from "#private/lib/config";
import * as billing from "#private/routers/billing";
import * as remoteExitNode from "#private/routers/remoteExitNode";
import * as loginPage from "#private/routers/loginPage";
import * as orgIdp from "#private/routers/orgIdp";
import * as globalIdp from "#private/routers/idp";
import * as idp from "@server/routers/idp";
import * as domain from "#private/routers/domain";
import * as auth from "#private/routers/auth";
import * as license from "#private/routers/license";
import * as generateLicense from "#private/routers/generatedLicense";
import * as logs from "#private/routers/auditLogs";
import {
    queryAiSessionLogs,
    exportAiSessionLogs
} from "@server/routers/auditLogs";
import * as misc from "#private/routers/misc";
import * as approval from "#private/routers/approvals";
import * as resourceSession from "#private/routers/resourceSession";
import * as user from "#private/routers/user";
import * as client from "#private/routers/client";
import * as siteProvisioning from "#private/routers/siteProvisioning";
import * as eventStreamingDestination from "#private/routers/eventStreamingDestination";
import * as alertRule from "#private/routers/alertRule";
import * as healthChecks from "#private/routers/healthChecks";
import * as policy from "#private/routers/policy";
import * as customDnsRecord from "#private/routers/customDnsRecord";
import * as roleClientSettings from "#private/routers/roleClientSettings";
import * as dnsBlocking from "#private/routers/dnsBlocking";
import * as aiGovernance from "#private/routers/aiGovernance";
import {
    verifyOrgAccess,
    verifyDomainAccess,
    verifyUserHasAction,
    verifyUserIsServerAdmin,
    verifySiteAccess,
    verifyClientAccess,
    verifyLimits,
    verifyRoleAccess,
    verifyUserAccess,
    verifyUserCanSetUserOrgRoles,
    verifySiteProvisioningKeyAccess,
    verifyIsLoggedInUser,
    verifyAdmin,
    verifyResourcePolicyAccess,
    verifyResourceAccess
} from "@server/middlewares";
import { ActionsEnum } from "@server/auth/actions";
import {
    logActionAudit,
    verifyIdpAccess,
    verifyLoginPageAccess,
    verifyRemoteExitNodeAccess,
    verifyValidSubscription
} from "#private/middlewares";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import createHttpError from "http-errors";
import HttpCode from "@server/types/HttpCode";
import { verifyValidLicense } from "../middlewares/verifyValidLicense";
import { build } from "@server/build";
import {
    unauthenticated as ua,
    authenticated as a,
    authRouter as aa
} from "@server/routers/external";
import { tierMatrix } from "@server/lib/billing/tierMatrix";

export const authenticated = a;
export const unauthenticated = ua;
export const authRouter = aa;

unauthenticated.post(
    "/remote-exit-node/quick-start",
    verifyValidLicense,
    rateLimit({
        windowMs: 60 * 60 * 1000,
        max: 5,
        keyGenerator: (req) => `${req.path}:${ipKeyGenerator(req.ip || "")}`,
        handler: (req, res, next) => {
            const message = `You can only create 5 remote exit nodes every hour. Please try again later.`;
            return next(createHttpError(HttpCode.TOO_MANY_REQUESTS, message));
        },
        store: createStore()
    }),
    remoteExitNode.quickStartRemoteExitNode
);

// no license/plan check: anyone can create an org IdP to see what it offers,
// but configuring it (update/import) and signing in with it are paid
authenticated.put(
    "/org/:orgId/idp/oidc",
    orgIdp.requireOrgIdentityProviderMode,
    verifyOrgAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.createIdp),
    logActionAudit(ActionsEnum.createIdp),
    orgIdp.createOrgOidcIdp
);

authenticated.post(
    "/org/:orgId/idp/:idpId/import",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.orgOidc),
    orgIdp.requireOrgIdentityProviderMode,
    verifyOrgAccess,
    verifyLimits,
    verifyAdmin,
    logActionAudit(ActionsEnum.createIdp),
    orgIdp.importOrgIdp
);

authenticated.post(
    "/org/:orgId/idp/:idpId/oidc",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.orgOidc),
    orgIdp.requireOrgIdentityProviderMode,
    verifyOrgAccess,
    verifyIdpAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.updateIdp),
    logActionAudit(ActionsEnum.updateIdp),
    orgIdp.updateOrgOidcIdp
);

authenticated.post(
    "/org/:orgId/idp/:idpId/sync",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.idpAPIIntegration),
    orgIdp.requireOrgIdentityProviderMode,
    verifyOrgAccess,
    verifyIdpAccess,
    verifyUserHasAction(ActionsEnum.updateIdp),
    logActionAudit(ActionsEnum.updateIdp),
    orgIdp.syncOrgIdp
);

authenticated.post(
    "/org/:orgId/idp/:idpId/identifier-migration",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.idpAPIIntegration),
    orgIdp.requireOrgIdentityProviderMode,
    verifyOrgAccess,
    verifyIdpAccess,
    verifyUserHasAction(ActionsEnum.updateIdp),
    logActionAudit(ActionsEnum.updateIdp),
    orgIdp.migrateOrgIdpIdentifier
);

authenticated.post(
    "/org/:orgId/idp/:idpId/api-integration/test",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.idpAPIIntegration),
    orgIdp.requireOrgIdentityProviderMode,
    verifyOrgAccess,
    verifyIdpAccess,
    verifyUserHasAction(ActionsEnum.updateIdp),
    orgIdp.testOrgIdpApiIntegration
);

// any IdP the org can add users from (org or global IdP mode), so no
// `requireOrgIdentityProviderMode` / `verifyIdpAccess`
authenticated.get(
    "/org/:orgId/idp/:idpId/directory-user",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.idpAPIIntegration),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.createOrgUser),
    orgIdp.lookupOrgIdpDirectoryUser
);

authenticated.put(
    "/org/:orgId/idp/:idpId/oidc/test-links",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.orgOidc),
    orgIdp.requireOrgIdentityProviderMode,
    verifyOrgAccess,
    verifyIdpAccess,
    verifyUserHasAction(ActionsEnum.updateIdp),
    idp.createIdpTestLink
);

authenticated.get(
    "/org/:orgId/idp/:idpId/oidc/test-links",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.orgOidc),
    orgIdp.requireOrgIdentityProviderMode,
    verifyOrgAccess,
    verifyIdpAccess,
    verifyUserHasAction(ActionsEnum.updateIdp),
    idp.listIdpTestLinks
);

authenticated.get(
    "/org/:orgId/idp/:idpId/oidc/test-results/latest",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.orgOidc),
    orgIdp.requireOrgIdentityProviderMode,
    verifyOrgAccess,
    verifyIdpAccess,
    verifyUserHasAction(ActionsEnum.updateIdp),
    idp.getLatestIdpTestResult
);

authenticated.get(
    "/org/:orgId/idp/:idpId/oidc/test-links/:linkId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.orgOidc),
    orgIdp.requireOrgIdentityProviderMode,
    verifyOrgAccess,
    verifyIdpAccess,
    verifyUserHasAction(ActionsEnum.updateIdp),
    idp.getIdpTestLink
);

authenticated.delete(
    "/org/:orgId/idp/:idpId/oidc/test-links/:linkId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.orgOidc),
    orgIdp.requireOrgIdentityProviderMode,
    verifyOrgAccess,
    verifyIdpAccess,
    verifyUserHasAction(ActionsEnum.updateIdp),
    idp.deleteIdpTestLink
);

// global IdP (server admin), the handler refuses org identity provider mode
authenticated.post(
    "/idp/:idpId/sync",
    verifyValidLicense,
    verifyUserIsServerAdmin,
    globalIdp.syncIdp
);

authenticated.post(
    "/idp/:idpId/identifier-migration",
    verifyValidLicense,
    verifyUserIsServerAdmin,
    globalIdp.migrateIdpIdentifier
);

authenticated.post(
    "/idp/:idpId/api-integration/test",
    verifyValidLicense,
    verifyUserIsServerAdmin,
    globalIdp.testIdpApiIntegration
);

authenticated.delete(
    "/org/:orgId/idp/:idpId",
    verifyValidLicense,
    orgIdp.requireOrgIdentityProviderMode,
    verifyOrgAccess,
    verifyIdpAccess,
    verifyUserHasAction(ActionsEnum.deleteIdp),
    logActionAudit(ActionsEnum.deleteIdp),
    orgIdp.deleteOrgIdp
);

authenticated.delete(
    "/org/:orgId/idp/:idpId/association",
    verifyValidLicense,
    orgIdp.requireOrgIdentityProviderMode,
    verifyOrgAccess,
    verifyIdpAccess,
    verifyUserHasAction(ActionsEnum.deleteIdp),
    logActionAudit(ActionsEnum.deleteIdp),
    orgIdp.unassociateOrgIdp
);

// no license check: an IdP created without the plan must still be viewable
authenticated.get(
    "/org/:orgId/idp/:idpId",
    verifyOrgAccess,
    verifyIdpAccess,
    verifyUserHasAction(ActionsEnum.getIdp),
    orgIdp.getOrgIdp
);

authenticated.get("/org/:orgId/idp", orgIdp.listOrgIdps); // anyone can see this; it's just a list of idp names and ids

authenticated.get(
    "/user/:userId/admin-org-idps",
    verifyIsLoggedInUser,
    orgIdp.listUserAdminOrgIdps
);

if (build === "saas") {
    authenticated.post(
        "/org/:orgId/billing/create-checkout-session",
        verifyOrgAccess,
        verifyUserHasAction(ActionsEnum.billing),
        logActionAudit(ActionsEnum.billing),
        billing.createCheckoutSession
    );

    authenticated.post(
        "/org/:orgId/billing/change-tier",
        verifyOrgAccess,
        verifyUserHasAction(ActionsEnum.billing),
        logActionAudit(ActionsEnum.billing),
        billing.changeTier
    );

    authenticated.post(
        "/org/:orgId/billing/create-portal-session",
        verifyOrgAccess,
        verifyUserHasAction(ActionsEnum.billing),
        logActionAudit(ActionsEnum.billing),
        billing.createPortalSession
    );

    authenticated.get(
        "/org/:orgId/billing/subscriptions",
        verifyOrgAccess,
        verifyUserHasAction(ActionsEnum.billing),
        billing.getOrgSubscriptions
    );

    authenticated.get(
        "/org/:orgId/billing/usage",
        verifyOrgAccess,
        verifyUserHasAction(ActionsEnum.billing),
        billing.getOrgUsage
    );

    authenticated.get(
        "/org/:orgId/license",
        verifyOrgAccess,
        generateLicense.listSaasLicenseKeys
    );

    authenticated.put(
        "/org/:orgId/license",
        verifyOrgAccess,
        generateLicense.generateNewLicense
    );

    // Paid license keys: change quantities (billed immediately) or cancel
    authenticated.post(
        "/org/:orgId/license/:licenseKey/preview",
        verifyOrgAccess,
        verifyUserHasAction(ActionsEnum.billing),
        generateLicense.previewLicenseUpdate
    );

    authenticated.post(
        "/org/:orgId/license/:licenseKey",
        verifyOrgAccess,
        verifyUserHasAction(ActionsEnum.billing),
        logActionAudit(ActionsEnum.billing),
        generateLicense.updateLicense
    );

    authenticated.post(
        "/org/:orgId/license/:licenseKey/cancel",
        verifyOrgAccess,
        verifyUserHasAction(ActionsEnum.billing),
        logActionAudit(ActionsEnum.billing),
        generateLicense.cancelLicense
    );

    authenticated.post(
        "/org/:orgId/license/:licenseKey/portal-session",
        verifyOrgAccess,
        verifyUserHasAction(ActionsEnum.billing),
        logActionAudit(ActionsEnum.billing),
        generateLicense.createLicensePortalSession
    );

    authenticated.post(
        "/org/:orgId/license/:licenseKey/clear-instance-name",
        verifyOrgAccess,
        verifyUserHasAction(ActionsEnum.billing),
        generateLicense.clearInstanceName
    );

    // Support request about a self-hosted license; the email includes the
    // license's details
    authenticated.post(
        "/org/:orgId/license-support-request",
        verifyOrgAccess,
        rateLimit({
            windowMs: 15 * 60 * 1000,
            max: 3,
            keyGenerator: (req) =>
                `sendLicenseSupportRequest:${req.user?.userId || ipKeyGenerator(req.ip || "")}`,
            handler: (req, res, next) => {
                const message = `You can only send 3 support requests every 15 minutes. Please try again later.`;
                return next(
                    createHttpError(HttpCode.TOO_MANY_REQUESTS, message)
                );
            },
            store: createStore()
        }),
        generateLicense.sendLicenseSupportEmail
    );

    authenticated.post(
        "/send-support-request",
        rateLimit({
            windowMs: 15 * 60 * 1000,
            max: 3,
            keyGenerator: (req) =>
                `sendSupportRequest:${req.user?.userId || ipKeyGenerator(req.ip || "")}`,
            handler: (req, res, next) => {
                const message = `You can only send 3 support requests every 15 minutes. Please try again later.`;
                return next(
                    createHttpError(HttpCode.TOO_MANY_REQUESTS, message)
                );
            },
            store: createStore()
        }),
        misc.sendSupportEmail
    );

    // "Ask Pangolin AI" in the dashboard sidebar; configured by the
    // `ai_assistant` section of the private config file
    authenticated.post(
        "/ai-assistant/chat",
        rateLimit({
            windowMs: 60 * 1000,
            max: () =>
                privateConfig.getRawPrivateConfig().ai_assistant
                    ?.rate_limit_per_minute ?? 10,
            keyGenerator: (req) =>
                `aiAssistantChat:${req.user?.userId || ipKeyGenerator(req.ip || "")}`,
            handler: (req, res, next) => {
                return next(
                    createHttpError(
                        HttpCode.TOO_MANY_REQUESTS,
                        "Too many questions. Please wait a minute and try again."
                    )
                );
            },
            store: createStore()
        }),
        misc.askAiAssistant
    );

    // thumbs up/down on an "Ask Pangolin AI" answer
    authenticated.post(
        "/ai-assistant/feedback",
        rateLimit({
            windowMs: 60 * 1000,
            max: 60,
            keyGenerator: (req) =>
                `aiAssistantFeedback:${req.user?.userId || ipKeyGenerator(req.ip || "")}`,
            handler: (req, res, next) => {
                return next(
                    createHttpError(
                        HttpCode.TOO_MANY_REQUESTS,
                        "Too many requests. Please wait a minute and try again."
                    )
                );
            },
            store: createStore()
        }),
        misc.aiAssistantFeedback
    );
}

authenticated.get(
    "/domain/namespaces",
    verifyValidLicense,
    domain.listDomainNamespaces
);

authenticated.get(
    "/domain/check-namespace-availability",
    verifyValidLicense,
    domain.checkDomainNamespaceAvailability
);

authenticated.get(
    "/org/:orgId/domain/:domainId/custom-dns-records",
    verifyValidLicense,
    verifyOrgAccess,
    verifyDomainAccess,
    verifyUserHasAction(ActionsEnum.listCustomDnsRecords),
    customDnsRecord.listCustomDnsRecords
);

authenticated.put(
    "/org/:orgId/domain/:domainId/custom-dns-record",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.customDnsRecords),
    verifyOrgAccess,
    verifyDomainAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.createCustomDnsRecord),
    logActionAudit(ActionsEnum.createCustomDnsRecord),
    customDnsRecord.createCustomDnsRecord
);

authenticated.post(
    "/org/:orgId/domain/:domainId/custom-dns-record/:customDnsRecordId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.customDnsRecords),
    verifyOrgAccess,
    verifyDomainAccess,
    verifyUserHasAction(ActionsEnum.updateCustomDnsRecord),
    logActionAudit(ActionsEnum.updateCustomDnsRecord),
    customDnsRecord.updateCustomDnsRecord
);

authenticated.delete(
    "/org/:orgId/domain/:domainId/custom-dns-record/:customDnsRecordId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.customDnsRecords),
    verifyOrgAccess,
    verifyDomainAccess,
    verifyUserHasAction(ActionsEnum.deleteCustomDnsRecord),
    logActionAudit(ActionsEnum.deleteCustomDnsRecord),
    customDnsRecord.deleteCustomDnsRecord
);

authenticated.put(
    "/org/:orgId/remote-exit-node",
    verifyValidLicense,
    verifyOrgAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.createRemoteExitNode),
    logActionAudit(ActionsEnum.createRemoteExitNode),
    remoteExitNode.createRemoteExitNode
);

authenticated.get(
    "/org/:orgId/remote-exit-nodes",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.listRemoteExitNode),
    remoteExitNode.listRemoteExitNodes
);

authenticated.get(
    "/org/:orgId/remote-exit-node/:remoteExitNodeId",
    verifyValidLicense,
    verifyOrgAccess,
    verifyRemoteExitNodeAccess,
    verifyUserHasAction(ActionsEnum.getRemoteExitNode),
    remoteExitNode.getRemoteExitNode
);

authenticated.get(
    "/org/:orgId/pick-remote-exit-node-defaults",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.createRemoteExitNode),
    remoteExitNode.pickRemoteExitNodeDefaults
);

authenticated.delete(
    "/org/:orgId/remote-exit-node/:remoteExitNodeId",
    verifyValidLicense,
    verifyOrgAccess,
    verifyRemoteExitNodeAccess,
    verifyUserHasAction(ActionsEnum.deleteRemoteExitNode),
    logActionAudit(ActionsEnum.deleteRemoteExitNode),
    remoteExitNode.deleteRemoteExitNode
);

authenticated.get(
    "/org/:orgId/remote-exit-node/:remoteExitNodeId/resources",
    verifyValidLicense,
    verifyOrgAccess,
    verifyRemoteExitNodeAccess,
    verifyUserHasAction(ActionsEnum.getRemoteExitNode),
    remoteExitNode.listRemoteExitNodeResources
);

authenticated.post(
    "/org/:orgId/remote-exit-node/:remoteExitNodeId/resources",
    verifyValidLicense,
    verifyOrgAccess,
    verifyRemoteExitNodeAccess,
    verifyUserHasAction(ActionsEnum.updateRemoteExitNode),
    logActionAudit(ActionsEnum.updateRemoteExitNode),
    remoteExitNode.setRemoteExitNodeResources
);

authenticated.get(
    "/org/:orgId/remote-exit-node/:remoteExitNodeId/preference-labels",
    verifyValidLicense,
    verifyOrgAccess,
    verifyRemoteExitNodeAccess,
    verifyUserHasAction(ActionsEnum.getRemoteExitNode),
    remoteExitNode.listRemoteExitNodePreferenceLabels
);

authenticated.post(
    "/org/:orgId/remote-exit-node/:remoteExitNodeId/preference-labels",
    verifyValidLicense,
    verifyOrgAccess,
    verifyRemoteExitNodeAccess,
    verifyUserHasAction(ActionsEnum.updateRemoteExitNode),
    logActionAudit(ActionsEnum.updateRemoteExitNode),
    remoteExitNode.setRemoteExitNodePreferenceLabels
);

authenticated.put(
    "/org/:orgId/login-page",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.loginPageDomain),
    verifyOrgAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.createLoginPage),
    logActionAudit(ActionsEnum.createLoginPage),
    loginPage.createLoginPage
);

authenticated.post(
    "/org/:orgId/login-page/:loginPageId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.loginPageDomain),
    verifyOrgAccess,
    verifyLoginPageAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.updateLoginPage),
    logActionAudit(ActionsEnum.updateLoginPage),
    loginPage.updateLoginPage
);

authenticated.delete(
    "/org/:orgId/login-page/:loginPageId",
    verifyValidLicense,
    verifyOrgAccess,
    verifyLoginPageAccess,
    verifyUserHasAction(ActionsEnum.deleteLoginPage),
    logActionAudit(ActionsEnum.deleteLoginPage),
    loginPage.deleteLoginPage
);

authenticated.get(
    "/org/:orgId/login-page",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.getLoginPage),
    loginPage.getLoginPage
);

authenticated.get(
    "/org/:orgId/approvals",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.deviceApprovals),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.listApprovals),
    logActionAudit(ActionsEnum.listApprovals),
    approval.listApprovals
);

authenticated.get(
    "/org/:orgId/resource-sessions",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.resourceSessions),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.listResourceSessions),
    resourceSession.listResourceSessions
);

authenticated.delete(
    "/org/:orgId/resource-session/:sessionId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.resourceSessions),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.deleteResourceSession),
    logActionAudit(ActionsEnum.deleteResourceSession),
    resourceSession.deleteResourceSession
);

authenticated.get(
    "/org/:orgId/approvals/count",
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.listApprovals),
    approval.countApprovals
);

authenticated.delete(
    [
        "/resource-policy/:resourcePolicyId",
        "/public-resource-policy/:resourcePolicyId"
    ],
    verifyResourcePolicyAccess,
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.resourcePolicies),
    verifyLimits,
    verifyUserHasAction(ActionsEnum.deleteResourcePolicy),
    logActionAudit(ActionsEnum.deleteResourcePolicy),
    policy.deleteResourcePolicy
);

authenticated.get(
    ["/org/:orgId/resource-policies", "/org/:orgId/public-resource-policies"],
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.resourcePolicies),
    verifyOrgAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.listResourcePolicies),
    logActionAudit(ActionsEnum.listResourcePolicies),
    policy.listResourcePolicies
);

authenticated.post(
    ["/org/:orgId/resource-policy", "/org/:orgId/public-resource-policy"],
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.resourcePolicies),
    verifyOrgAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.createResourcePolicy),
    logActionAudit(ActionsEnum.createResourcePolicy),
    policy.createResourcePolicy
);

authenticated.put(
    "/org/:orgId/approvals/:approvalId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.deviceApprovals),
    verifyOrgAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.updateApprovals),
    logActionAudit(ActionsEnum.updateApprovals),
    approval.processPendingApproval
);

authenticated.get(
    "/org/:orgId/login-page-branding",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.loginPageBranding),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.getLoginPage),
    logActionAudit(ActionsEnum.getLoginPage),
    loginPage.getLoginPageBranding
);

authenticated.put(
    "/org/:orgId/login-page-branding",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.loginPageBranding),
    verifyOrgAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.updateLoginPage),
    logActionAudit(ActionsEnum.updateLoginPage),
    loginPage.upsertLoginPageBranding
);

authenticated.delete(
    "/org/:orgId/login-page-branding",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.deleteLoginPage),
    logActionAudit(ActionsEnum.deleteLoginPage),
    loginPage.deleteLoginPageBranding
);

authRouter.post(
    "/remoteExitNode/get-token",
    verifyValidLicense,
    rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 900,
        keyGenerator: (req) =>
            `remoteExitNodeGetToken:${req.body.newtId || ipKeyGenerator(req.ip || "")}`,
        handler: (req, res, next) => {
            const message = `You can only request an remoteExitNodeToken token ${900} times every ${15} minutes. Please try again later.`;
            return next(createHttpError(HttpCode.TOO_MANY_REQUESTS, message));
        },
        store: createStore()
    }),
    remoteExitNode.getRemoteExitNodeToken
);

authRouter.post(
    "/transfer-session-token",
    verifyValidLicense,
    rateLimit({
        windowMs: 1 * 60 * 1000,
        max: 60,
        keyGenerator: (req) =>
            `transferSessionToken:${ipKeyGenerator(req.ip || "")}`,
        handler: (req, res, next) => {
            const message = `You can only transfer a session token ${5} times every ${1} minute. Please try again later.`;
            return next(createHttpError(HttpCode.TOO_MANY_REQUESTS, message));
        },
        store: createStore()
    }),
    auth.transferSession
);

if (build !== "saas") {
    authenticated.post(
        "/license/activate",
        verifyUserIsServerAdmin,
        license.activateLicense
    );

    authenticated.get(
        "/license/keys",
        verifyUserIsServerAdmin,
        license.listLicenseKeys
    );

    authenticated.delete(
        "/license/:licenseKey",
        verifyUserIsServerAdmin,
        license.deleteLicenseKey
    );

    authenticated.post(
        "/license/recheck",
        verifyUserIsServerAdmin,
        license.recheckStatus
    );
}

authenticated.get(
    "/org/:orgId/logs/action",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.actionLogs),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.exportLogs),
    logs.queryActionAuditLogs
);

authenticated.get(
    "/org/:orgId/logs/action/export",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.logExport),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.exportLogs),
    logActionAudit(ActionsEnum.exportLogs),
    logs.exportActionAuditLogs
);

authenticated.get(
    "/org/:orgId/logs/access",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.accessLogs),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.exportLogs),
    logs.queryAccessAuditLogs
);

authenticated.get(
    "/org/:orgId/logs/access/export",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.logExport),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.exportLogs),
    logActionAudit(ActionsEnum.exportLogs),
    logs.exportAccessAuditLogs
);

authenticated.get(
    "/org/:orgId/logs/connection",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.connectionLogs),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.exportLogs),
    logs.queryConnectionAuditLogs
);

authenticated.get(
    "/org/:orgId/logs/connection/export",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.logExport),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.exportLogs),
    logActionAudit(ActionsEnum.exportLogs),
    logs.exportConnectionAuditLogs
);

authenticated.get(
    "/org/:orgId/logs/ai",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.aiSessionLogs),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.viewLogs),
    queryAiSessionLogs
);

authenticated.get(
    "/org/:orgId/logs/ai/export",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.aiSessionLogs),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.exportLogs),
    logActionAudit(ActionsEnum.exportLogs),
    exportAiSessionLogs
);

authenticated.get(
    "/org/:orgId/logs/ssh",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.sshSessionLogs),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.viewLogs),
    logs.querySshSessionLogs
);

authenticated.get(
    "/org/:orgId/logs/ssh/export",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.logExport),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.exportLogs),
    logActionAudit(ActionsEnum.exportLogs),
    logs.exportSshSessionLogs
);

authenticated.get(
    "/org/:orgId/logs/ssh/:sshSessionLogId/commands",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.sshSessionLogs),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.viewLogs),
    logs.querySshSessionCommands
);

authenticated.post(
    "/user/:userId/add-role/:roleId",
    verifyRoleAccess,
    verifyUserAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.addUserRole),
    logActionAudit(ActionsEnum.addUserRole),
    user.addUserRole
);

authenticated.delete(
    "/user/:userId/remove-role/:roleId",
    verifyRoleAccess,
    verifyUserAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.removeUserRole),
    logActionAudit(ActionsEnum.removeUserRole),
    user.removeUserRole
);

authenticated.post(
    "/user/:userId/org/:orgId/roles",
    verifyOrgAccess,
    verifyUserAccess,
    verifyLimits,
    verifyUserCanSetUserOrgRoles(),
    logActionAudit(ActionsEnum.setUserOrgRoles),
    user.setUserOrgRoles
);

authenticated.post(
    "/client/:clientId/add-role/:roleId",
    verifyClientAccess,
    verifyRoleAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.addClientRole),
    logActionAudit(ActionsEnum.addClientRole),
    client.addClientRole
);

authenticated.delete(
    "/client/:clientId/remove-role/:roleId",
    verifyClientAccess,
    verifyRoleAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.removeClientRole),
    logActionAudit(ActionsEnum.removeClientRole),
    client.removeClientRole
);

authenticated.post(
    "/client/:clientId/roles",
    verifyClientAccess,
    verifyRoleAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.setClientRoles),
    logActionAudit(ActionsEnum.setClientRoles),
    client.setClientRoles
);

authenticated.put(
    "/org/:orgId/site-provisioning-key",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.siteProvisioningKeys),
    verifyOrgAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.createSiteProvisioningKey),
    logActionAudit(ActionsEnum.createSiteProvisioningKey),
    siteProvisioning.createSiteProvisioningKey
);

authenticated.get(
    "/org/:orgId/site-provisioning-keys",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.siteProvisioningKeys),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.listSiteProvisioningKeys),
    siteProvisioning.listSiteProvisioningKeys
);

authenticated.delete(
    "/org/:orgId/site-provisioning-key/:siteProvisioningKeyId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.siteProvisioningKeys),
    verifyOrgAccess,
    verifySiteProvisioningKeyAccess,
    verifyUserHasAction(ActionsEnum.deleteSiteProvisioningKey),
    logActionAudit(ActionsEnum.deleteSiteProvisioningKey),
    siteProvisioning.deleteSiteProvisioningKey
);

authenticated.patch(
    "/org/:orgId/site-provisioning-key/:siteProvisioningKeyId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.siteProvisioningKeys),
    verifyOrgAccess,
    verifySiteProvisioningKeyAccess,
    verifyUserHasAction(ActionsEnum.updateSiteProvisioningKey),
    logActionAudit(ActionsEnum.updateSiteProvisioningKey),
    siteProvisioning.updateSiteProvisioningKey
);

authenticated.put(
    "/org/:orgId/event-streaming-destination",
    verifyValidLicense,
    verifyOrgAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.createEventStreamingDestination),
    logActionAudit(ActionsEnum.createEventStreamingDestination),
    eventStreamingDestination.createEventStreamingDestination
);

authenticated.post(
    "/org/:orgId/event-streaming-destination/:destinationId",
    verifyValidLicense,
    verifyOrgAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.updateEventStreamingDestination),
    logActionAudit(ActionsEnum.updateEventStreamingDestination),
    eventStreamingDestination.updateEventStreamingDestination
);

authenticated.delete(
    "/org/:orgId/event-streaming-destination/:destinationId",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.deleteEventStreamingDestination),
    logActionAudit(ActionsEnum.deleteEventStreamingDestination),
    eventStreamingDestination.deleteEventStreamingDestination
);

authenticated.get(
    "/org/:orgId/event-streaming-destinations",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.listEventStreamingDestinations),
    eventStreamingDestination.listEventStreamingDestinations
);

// Creating a destination is what lets a user send events to an arbitrary
// endpoint, so testing one needs the same permission
authenticated.post(
    "/org/:orgId/event-streaming-destinations/test",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.createEventStreamingDestination),
    rateLimit({
        windowMs: 60 * 1000,
        max: 10,
        keyGenerator: (req) =>
            `testEventStreamingDestination:${req.params.orgId}`,
        handler: (req, res, next) => {
            const message =
                "You can only send 10 test events a minute. Please try again later.";
            return next(createHttpError(HttpCode.TOO_MANY_REQUESTS, message));
        },
        store: createStore()
    }),
    eventStreamingDestination.testEventStreamingDestination
);

authenticated.put(
    "/org/:orgId/alert-rule",
    verifyValidLicense,
    verifyOrgAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.createAlertRule),
    logActionAudit(ActionsEnum.createAlertRule),
    alertRule.createAlertRule
);

authenticated.post(
    "/org/:orgId/alert-rule/:alertRuleId",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.updateAlertRule),
    logActionAudit(ActionsEnum.updateAlertRule),
    alertRule.updateAlertRule
);

authenticated.delete(
    "/org/:orgId/alert-rule/:alertRuleId",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.deleteAlertRule),
    logActionAudit(ActionsEnum.deleteAlertRule),
    alertRule.deleteAlertRule
);

authenticated.get(
    "/org/:orgId/alert-rules",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.listAlertRules),
    alertRule.listAlertRules
);

authenticated.post(
    "/org/:orgId/test-alert-rule",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.testAlertRule),
    alertRule.testAlertRule
);

authenticated.get(
    "/org/:orgId/alert-rule/:alertRuleId",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.getAlertRule),
    alertRule.getAlertRule
);

authenticated.get(
    "/org/:orgId/health-checks",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.listHealthChecks),
    healthChecks.listHealthChecks
);

authenticated.put(
    "/org/:orgId/health-check",
    verifyValidLicense,
    verifyOrgAccess,
    verifyLimits,
    verifyUserHasAction(ActionsEnum.createHealthCheck),
    logActionAudit(ActionsEnum.createHealthCheck),
    healthChecks.createHealthCheck
);

authenticated.post(
    "/org/:orgId/health-check/:healthCheckId",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.updateHealthCheck),
    logActionAudit(ActionsEnum.updateHealthCheck),
    healthChecks.updateHealthCheck
);

authenticated.delete(
    "/org/:orgId/health-check/:healthCheckId",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.deleteHealthCheck),
    logActionAudit(ActionsEnum.deleteHealthCheck),
    healthChecks.deleteHealthCheck
);

authenticated.get(
    "/org/:orgId/health-check/:healthCheckId/status-history",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.getTarget),
    healthChecks.getHealthCheckStatusHistory
);

authenticated.get(
    "/org/:orgId/health-check-status-histories",
    verifyValidLicense,
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.getTarget),
    healthChecks.getBatchedHealthCheckStatusHistory
);

authenticated.post(
    "/org/:orgId/logs/access/attempt",
    verifyOrgAccess,
    logs.logAccessAuditAttempt
);

authenticated.get(
    "/role/:roleId/client-settings",
    verifyRoleAccess,
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.clientSettings),
    verifyUserHasAction(ActionsEnum.getRoleClientSettings),
    roleClientSettings.getRoleClientSettings
);

authenticated.post(
    "/role/:roleId/client-settings",
    verifyRoleAccess,
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.clientSettings),
    verifyUserHasAction(ActionsEnum.updateRoleClientSettings),
    logActionAudit(ActionsEnum.updateRoleClientSettings),
    roleClientSettings.updateRoleClientSettings
);

// DNS blocking: categories, custom lists, per-role selections and the query log
authenticated.get(
    "/org/:orgId/dns-block-lists",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.listDnsBlockLists),
    dnsBlocking.listDnsBlockLists
);

authenticated.get(
    "/org/:orgId/dns-block-list/:listId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.getDnsBlockList),
    dnsBlocking.getDnsBlockList
);

authenticated.put(
    "/org/:orgId/dns-block-list",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.createDnsBlockList),
    logActionAudit(ActionsEnum.createDnsBlockList),
    dnsBlocking.createDnsBlockList
);

authenticated.post(
    "/org/:orgId/dns-block-list/:listId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.updateDnsBlockList),
    logActionAudit(ActionsEnum.updateDnsBlockList),
    dnsBlocking.updateDnsBlockList
);

authenticated.post(
    "/org/:orgId/dns-block-list/:listId/refresh",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.updateDnsBlockList),
    logActionAudit(ActionsEnum.updateDnsBlockList),
    dnsBlocking.refreshDnsBlockList
);

authenticated.delete(
    "/org/:orgId/dns-block-list/:listId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.deleteDnsBlockList),
    logActionAudit(ActionsEnum.deleteDnsBlockList),
    dnsBlocking.deleteDnsBlockList
);

authenticated.get(
    "/org/:orgId/dns-block-page",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.getDnsBlockPage),
    dnsBlocking.getDnsBlockPage
);

authenticated.post(
    "/org/:orgId/dns-block-page",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.updateDnsBlockPage),
    logActionAudit(ActionsEnum.updateDnsBlockPage),
    dnsBlocking.updateDnsBlockPage
);

authenticated.get(
    "/org/:orgId/logs/dns",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.viewLogs),
    dnsBlocking.queryDnsQueryLogs
);

authenticated.get(
    "/org/:orgId/logs/dns/export",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyValidSubscription(tierMatrix.logExport),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.exportLogs),
    logActionAudit(ActionsEnum.exportLogs),
    dnsBlocking.exportDnsQueryLogs
);

authenticated.get(
    "/org/:orgId/logs/dns/analytics",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.viewLogs),
    dnsBlocking.queryDnsAnalytics
);

// AI app governance event log (lists and role settings are in the public router)

authenticated.get(
    "/org/:orgId/logs/ai-governance",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.aiGovernance),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.viewLogs),
    aiGovernance.queryAiGovernanceLogs
);

authenticated.get(
    "/org/:orgId/logs/ai-governance/export",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.aiGovernance),
    verifyValidSubscription(tierMatrix.logExport),
    verifyOrgAccess,
    verifyUserHasAction(ActionsEnum.exportLogs),
    logActionAudit(ActionsEnum.exportLogs),
    aiGovernance.exportAiGovernanceLogs
);
