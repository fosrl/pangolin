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

import * as orgIdp from "#private/routers/orgIdp";
import * as globalIdp from "#private/routers/idp";
import * as org from "#private/routers/org";
import * as logs from "#private/routers/auditLogs";
import * as alertEvents from "#private/routers/alertEvents";
import * as certificates from "@server/routers/certificates";
import * as siteProvisioning from "#private/routers/siteProvisioning";
import * as policy from "#private/routers/policy";
import * as eventStreamingDestination from "#private/routers/eventStreamingDestination";
import * as alertRule from "#private/routers/alertRule";
import * as resourceSession from "#private/routers/resourceSession";
import * as healthChecks from "#private/routers/healthChecks";
import * as resource from "#private/routers/resource";
import * as customDnsRecord from "#private/routers/customDnsRecord";
import * as roleClientSettings from "#private/routers/roleClientSettings";
import * as loginPage from "#private/routers/loginPage";
import * as dnsBlocking from "#private/routers/dnsBlocking";
import * as aiGovernance from "#private/routers/aiGovernance";
import {
    verifyApiKeyHasAction,
    verifyApiKeyDomainAccess,
    verifyApiKeyIsRoot,
    verifyApiKeyOrgAccess,
    verifyApiKeyIdpAccess,
    verifyApiKeyRoleAccess,
    verifyApiKeyUserAccess,
    verifyApiKeyClientAccess,
    verifyApiKeySiteProvisioningKeyAccess,
    verifyApiKeyResourcePolicyAccess,
    verifyLimits,
    verifyApiKeyResourceAccess
} from "@server/middlewares";
import * as user from "#private/routers/user";
import * as client from "#private/routers/client";
import {
    verifyValidSubscription,
    verifyValidLicense
} from "#private/middlewares";
import { ActionsEnum } from "@server/auth/actions";
import {
    unauthenticated as ua,
    authenticated as a
} from "@server/routers/integration";
import {
    queryAiSessionLogs,
    exportAiSessionLogs
} from "@server/routers/auditLogs";
import { logActionAudit } from "#private/middlewares";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { build } from "@server/build";

export const unauthenticated = ua;
export const authenticated = a;

if (build == "saas") {
    authenticated.post(
        "/org/:orgId/site/:siteId/trigger-alert",
        verifyApiKeyIsRoot,
        alertEvents.triggerSiteAlert
    );

    authenticated.post(
        "/org/:orgId/resource/:resourceId/trigger-alert",
        verifyApiKeyIsRoot,
        alertEvents.triggerResourceAlert
    );

    authenticated.post(
        "/org/:orgId/health-check/:healthCheckId/trigger-alert",
        verifyApiKeyIsRoot,
        alertEvents.triggerHealthCheckAlert
    );

    authenticated.post(
        "/cert/sync-to-newts",
        verifyApiKeyIsRoot,
        certificates.syncCertToNewts
    );

    authenticated.post(
        `/org/:orgId/send-usage-notification`,
        verifyApiKeyIsRoot, // We are the only ones who can use root key so its fine
        org.sendUsageNotification
    );

    authenticated.post(
        `/org/:orgId/send-trial-notification`,
        verifyApiKeyIsRoot,
        org.sendTrialNotification
    );
}

authenticated.delete(
    "/idp/:idpId",
    verifyApiKeyIsRoot,
    verifyApiKeyHasAction(ActionsEnum.deleteIdp),
    logActionAudit(ActionsEnum.deleteIdp),
    orgIdp.deleteOrgIdp
);

authenticated.get(
    "/org/:orgId/logs/action",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.actionLogs),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.exportLogs),
    logs.queryActionAuditLogs
);

authenticated.get(
    "/org/:orgId/logs/action/export",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.logExport),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.exportLogs),
    logActionAudit(ActionsEnum.exportLogs),
    logs.exportActionAuditLogs
);

authenticated.get(
    "/org/:orgId/logs/access",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.accessLogs),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.exportLogs),
    logs.queryAccessAuditLogs
);

authenticated.get(
    "/org/:orgId/logs/access/export",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.logExport),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.exportLogs),
    logActionAudit(ActionsEnum.exportLogs),
    logs.exportAccessAuditLogs
);

authenticated.get(
    "/org/:orgId/logs/connection",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.connectionLogs),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.exportLogs),
    logs.queryConnectionAuditLogs
);

authenticated.get(
    "/org/:orgId/logs/connection/export",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.logExport),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.exportLogs),
    logActionAudit(ActionsEnum.exportLogs),
    logs.exportConnectionAuditLogs
);

authenticated.get(
    "/org/:orgId/logs/ai",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.aiSessionLogs),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.viewLogs),
    queryAiSessionLogs
);

authenticated.get(
    "/org/:orgId/logs/ai/export",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.aiSessionLogs),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.exportLogs),
    logActionAudit(ActionsEnum.exportLogs),
    exportAiSessionLogs
);

authenticated.get(
    "/org/:orgId/domain/:domainId/custom-dns-records",
    verifyValidLicense,
    verifyApiKeyOrgAccess,
    verifyApiKeyDomainAccess,
    verifyApiKeyHasAction(ActionsEnum.listCustomDnsRecords),
    customDnsRecord.listCustomDnsRecords
);

authenticated.put(
    "/org/:orgId/domain/:domainId/custom-dns-record",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.customDnsRecords),
    verifyApiKeyOrgAccess,
    verifyApiKeyDomainAccess,
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.createCustomDnsRecord),
    logActionAudit(ActionsEnum.createCustomDnsRecord),
    customDnsRecord.createCustomDnsRecord
);

authenticated.post(
    "/org/:orgId/domain/:domainId/custom-dns-record/:customDnsRecordId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.customDnsRecords),
    verifyApiKeyOrgAccess,
    verifyApiKeyDomainAccess,
    verifyApiKeyHasAction(ActionsEnum.updateCustomDnsRecord),
    logActionAudit(ActionsEnum.updateCustomDnsRecord),
    customDnsRecord.updateCustomDnsRecord
);

authenticated.delete(
    "/org/:orgId/domain/:domainId/custom-dns-record/:customDnsRecordId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.customDnsRecords),
    verifyApiKeyOrgAccess,
    verifyApiKeyDomainAccess,
    verifyApiKeyHasAction(ActionsEnum.deleteCustomDnsRecord),
    logActionAudit(ActionsEnum.deleteCustomDnsRecord),
    customDnsRecord.deleteCustomDnsRecord
);

authenticated.get(
    "/org/:orgId/logs/ssh",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.sshSessionLogs),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.viewLogs),
    logs.querySshSessionLogs
);

authenticated.get(
    "/org/:orgId/logs/ssh/export",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.logExport),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.exportLogs),
    logActionAudit(ActionsEnum.exportLogs),
    logs.exportSshSessionLogs
);

authenticated.get(
    "/org/:orgId/logs/ssh/:sshSessionLogId/commands",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.sshSessionLogs),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.viewLogs),
    logs.querySshSessionCommands
);

authenticated.put(
    "/org/:orgId/idp/oidc",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.orgOidc),
    verifyApiKeyOrgAccess,
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.createIdp),
    logActionAudit(ActionsEnum.createIdp),
    orgIdp.createOrgOidcIdp
);

authenticated.post(
    "/org/:orgId/idp/:idpId/import",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.orgOidc),
    orgIdp.requireOrgIdentityProviderMode,
    verifyApiKeyIsRoot, // org keys can't belong to both the source and target org
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.createIdp),
    logActionAudit(ActionsEnum.createIdp),
    orgIdp.importOrgIdp
);

authenticated.delete(
    "/org/:orgId/idp/:idpId/association",
    verifyValidLicense,
    orgIdp.requireOrgIdentityProviderMode,
    verifyApiKeyIsRoot,
    verifyApiKeyHasAction(ActionsEnum.deleteIdp),
    logActionAudit(ActionsEnum.deleteIdp),
    orgIdp.unassociateOrgIdp
);

authenticated.post(
    "/org/:orgId/idp/:idpId/oidc",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.orgOidc),
    verifyApiKeyOrgAccess,
    verifyApiKeyIdpAccess,
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.updateIdp),
    logActionAudit(ActionsEnum.updateIdp),
    orgIdp.updateOrgOidcIdp
);

authenticated.post(
    "/org/:orgId/idp/:idpId/sync",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.idpAPIIntegration),
    verifyApiKeyOrgAccess,
    verifyApiKeyIdpAccess,
    verifyApiKeyHasAction(ActionsEnum.updateIdp),
    logActionAudit(ActionsEnum.updateIdp),
    orgIdp.syncOrgIdp
);

authenticated.post(
    "/org/:orgId/idp/:idpId/api-integration/test",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.idpAPIIntegration),
    verifyApiKeyOrgAccess,
    verifyApiKeyIdpAccess,
    verifyApiKeyHasAction(ActionsEnum.updateIdp),
    orgIdp.testOrgIdpApiIntegration
);

authenticated.post(
    "/idp/:idpId/sync",
    verifyValidLicense,
    verifyApiKeyIsRoot,
    verifyApiKeyHasAction(ActionsEnum.updateIdp),
    globalIdp.syncIdp
);

authenticated.post(
    "/idp/:idpId/api-integration/test",
    verifyValidLicense,
    verifyApiKeyIsRoot,
    verifyApiKeyHasAction(ActionsEnum.updateIdp),
    globalIdp.testIdpApiIntegration
);

authenticated.delete(
    "/org/:orgId/idp/:idpId",
    verifyValidLicense,
    verifyApiKeyOrgAccess,
    verifyApiKeyIdpAccess,
    verifyApiKeyHasAction(ActionsEnum.deleteIdp),
    logActionAudit(ActionsEnum.deleteIdp),
    orgIdp.deleteOrgIdp
);

authenticated.get(
    "/org/:orgId/idp/:idpId",
    verifyValidLicense,
    verifyApiKeyOrgAccess,
    verifyApiKeyIdpAccess,
    verifyApiKeyHasAction(ActionsEnum.getIdp),
    orgIdp.getOrgIdp
);

authenticated.get(
    "/org/:orgId/idp",
    verifyValidLicense,
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.listIdps),
    orgIdp.listOrgIdps
);

authenticated.post(
    "/user/:userId/add-role/:roleId",
    verifyApiKeyRoleAccess,
    verifyApiKeyUserAccess,
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.addUserRole),
    logActionAudit(ActionsEnum.addUserRole),
    user.addUserRole
);

authenticated.delete(
    "/user/:userId/remove-role/:roleId",
    verifyApiKeyRoleAccess,
    verifyApiKeyUserAccess,
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.removeUserRole),
    logActionAudit(ActionsEnum.removeUserRole),
    user.removeUserRole
);

authenticated.post(
    "/client/:clientId/add-role/:roleId",
    verifyApiKeyClientAccess,
    verifyApiKeyRoleAccess,
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.addClientRole),
    logActionAudit(ActionsEnum.addClientRole),
    client.addClientRole
);

authenticated.delete(
    "/client/:clientId/remove-role/:roleId",
    verifyApiKeyClientAccess,
    verifyApiKeyRoleAccess,
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.removeClientRole),
    logActionAudit(ActionsEnum.removeClientRole),
    client.removeClientRole
);

authenticated.post(
    "/client/:clientId/roles",
    verifyApiKeyClientAccess,
    verifyApiKeyRoleAccess,
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.setClientRoles),
    logActionAudit(ActionsEnum.setClientRoles),
    client.setClientRoles
);

authenticated.put(
    "/org/:orgId/site-provisioning-key",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.siteProvisioningKeys),
    verifyApiKeyOrgAccess,
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.createSiteProvisioningKey),
    logActionAudit(ActionsEnum.createSiteProvisioningKey),
    siteProvisioning.createSiteProvisioningKey
);

authenticated.get(
    "/org/:orgId/site-provisioning-keys",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.siteProvisioningKeys),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.listSiteProvisioningKeys),
    siteProvisioning.listSiteProvisioningKeys
);

authenticated.delete(
    "/org/:orgId/site-provisioning-key/:siteProvisioningKeyId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.siteProvisioningKeys),
    verifyApiKeyOrgAccess,
    verifyApiKeySiteProvisioningKeyAccess,
    verifyApiKeyHasAction(ActionsEnum.deleteSiteProvisioningKey),
    logActionAudit(ActionsEnum.deleteSiteProvisioningKey),
    siteProvisioning.deleteSiteProvisioningKey
);

authenticated.patch(
    "/org/:orgId/site-provisioning-key/:siteProvisioningKeyId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.siteProvisioningKeys),
    verifyApiKeyOrgAccess,
    verifyApiKeySiteProvisioningKeyAccess,
    verifyApiKeyHasAction(ActionsEnum.updateSiteProvisioningKey),
    logActionAudit(ActionsEnum.updateSiteProvisioningKey),
    siteProvisioning.updateSiteProvisioningKey
);

authenticated.get(
    ["/org/:orgId/resource-policies", "/org/:orgId/public-resource-policies"],
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.resourcePolicies),
    verifyApiKeyOrgAccess,
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.listResourcePolicies),
    logActionAudit(ActionsEnum.listResourcePolicies),
    policy.listResourcePolicies
);

authenticated.post(
    ["/org/:orgId/resource-policy", "/org/:orgId/public-resource-policy"],
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.resourcePolicies),
    verifyApiKeyOrgAccess,
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.createResourcePolicy),
    logActionAudit(ActionsEnum.createResourcePolicy),
    policy.createResourcePolicy
);

authenticated.delete(
    [
        "/resource-policy/:resourcePolicyId",
        "/public-resource-policy/:resourcePolicyId"
    ],
    verifyApiKeyResourcePolicyAccess,
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.resourcePolicies),
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.deleteResourcePolicy),
    logActionAudit(ActionsEnum.deleteResourcePolicy),
    policy.deleteResourcePolicy
);

authenticated.put(
    "/org/:orgId/event-streaming-destination",
    verifyApiKeyOrgAccess,
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.createEventStreamingDestination),
    logActionAudit(ActionsEnum.createEventStreamingDestination),
    eventStreamingDestination.createEventStreamingDestination
);

authenticated.post(
    "/org/:orgId/event-streaming-destination/:destinationId",
    verifyApiKeyOrgAccess,
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.updateEventStreamingDestination),
    logActionAudit(ActionsEnum.updateEventStreamingDestination),
    eventStreamingDestination.updateEventStreamingDestination
);

authenticated.delete(
    "/org/:orgId/event-streaming-destination/:destinationId",
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.deleteEventStreamingDestination),
    logActionAudit(ActionsEnum.deleteEventStreamingDestination),
    eventStreamingDestination.deleteEventStreamingDestination
);

authenticated.get(
    "/org/:orgId/event-streaming-destinations",
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.listEventStreamingDestinations),
    eventStreamingDestination.listEventStreamingDestinations
);

authenticated.put(
    "/org/:orgId/alert-rule",
    verifyApiKeyOrgAccess,
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.createAlertRule),
    logActionAudit(ActionsEnum.createAlertRule),
    alertRule.createAlertRule
);

authenticated.post(
    "/org/:orgId/alert-rule/:alertRuleId",
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.updateAlertRule),
    logActionAudit(ActionsEnum.updateAlertRule),
    alertRule.updateAlertRule
);

authenticated.delete(
    "/org/:orgId/alert-rule/:alertRuleId",
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.deleteAlertRule),
    logActionAudit(ActionsEnum.deleteAlertRule),
    alertRule.deleteAlertRule
);

authenticated.get(
    "/org/:orgId/alert-rules",
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.listAlertRules),
    alertRule.listAlertRules
);

authenticated.get(
    "/org/:orgId/alert-rule/:alertRuleId",
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.getAlertRule),
    alertRule.getAlertRule
);

authenticated.get(
    "/org/:orgId/resource-sessions",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.resourceSessions),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.listResourceSessions),
    resourceSession.listResourceSessions
);

authenticated.delete(
    "/org/:orgId/resource-session/:sessionId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.resourceSessions),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.deleteResourceSession),
    logActionAudit(ActionsEnum.deleteResourceSession),
    resourceSession.deleteResourceSession
);

authenticated.get(
    "/org/:orgId/health-checks",
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.listHealthChecks),
    healthChecks.listHealthChecks
);

authenticated.put(
    "/org/:orgId/health-check",
    verifyApiKeyOrgAccess,
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.createHealthCheck),
    logActionAudit(ActionsEnum.createHealthCheck),
    healthChecks.createHealthCheck
);

authenticated.post(
    "/org/:orgId/health-check/:healthCheckId",
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.updateHealthCheck),
    logActionAudit(ActionsEnum.updateHealthCheck),
    healthChecks.updateHealthCheck
);

authenticated.delete(
    "/org/:orgId/health-check/:healthCheckId",
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.deleteHealthCheck),
    logActionAudit(ActionsEnum.deleteHealthCheck),
    healthChecks.deleteHealthCheck
);

authenticated.get(
    "/org/:orgId/health-check/:healthCheckId/status-history",
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.getTarget),
    healthChecks.getHealthCheckStatusHistory
);

authenticated.get(
    "/org/:orgId/login-page-branding",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.loginPageBranding),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.getLoginPage),
    loginPage.getLoginPageBranding
);

authenticated.put(
    "/org/:orgId/login-page-branding",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.loginPageBranding),
    verifyApiKeyOrgAccess,
    verifyLimits,
    verifyApiKeyHasAction(ActionsEnum.updateLoginPage),
    logActionAudit(ActionsEnum.updateLoginPage),
    loginPage.upsertLoginPageBranding
);

authenticated.delete(
    "/org/:orgId/login-page-branding",
    verifyValidLicense,
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.deleteLoginPage),
    logActionAudit(ActionsEnum.deleteLoginPage),
    loginPage.deleteLoginPageBranding
);

authenticated.get(
    "/role/:roleId/client-settings",
    verifyApiKeyRoleAccess,
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.clientSettings),
    verifyApiKeyHasAction(ActionsEnum.getRoleClientSettings),
    roleClientSettings.getRoleClientSettings
);

authenticated.post(
    "/role/:roleId/client-settings",
    verifyApiKeyRoleAccess,
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.clientSettings),
    verifyApiKeyHasAction(ActionsEnum.updateRoleClientSettings),
    logActionAudit(ActionsEnum.updateRoleClientSettings),
    roleClientSettings.updateRoleClientSettings
);

// DNS blocking: categories, custom lists, per-role selections and the query log
authenticated.get(
    "/org/:orgId/dns-block-lists",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.listDnsBlockLists),
    dnsBlocking.listDnsBlockLists
);

authenticated.get(
    "/org/:orgId/dns-block-list/:listId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.getDnsBlockList),
    dnsBlocking.getDnsBlockList
);

authenticated.put(
    "/org/:orgId/dns-block-list",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.createDnsBlockList),
    logActionAudit(ActionsEnum.createDnsBlockList),
    dnsBlocking.createDnsBlockList
);

authenticated.post(
    "/org/:orgId/dns-block-list/:listId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.updateDnsBlockList),
    logActionAudit(ActionsEnum.updateDnsBlockList),
    dnsBlocking.updateDnsBlockList
);

authenticated.post(
    "/org/:orgId/dns-block-list/:listId/refresh",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.updateDnsBlockList),
    logActionAudit(ActionsEnum.updateDnsBlockList),
    dnsBlocking.refreshDnsBlockList
);

authenticated.delete(
    "/org/:orgId/dns-block-list/:listId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.deleteDnsBlockList),
    logActionAudit(ActionsEnum.deleteDnsBlockList),
    dnsBlocking.deleteDnsBlockList
);

authenticated.get(
    "/org/:orgId/dns-block-page",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.getDnsBlockPage),
    dnsBlocking.getDnsBlockPage
);

authenticated.post(
    "/org/:orgId/dns-block-page",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.updateDnsBlockPage),
    logActionAudit(ActionsEnum.updateDnsBlockPage),
    dnsBlocking.updateDnsBlockPage
);

authenticated.get(
    "/org/:orgId/logs/dns",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.viewLogs),
    dnsBlocking.queryDnsQueryLogs
);

authenticated.get(
    "/org/:orgId/logs/dns/export",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyValidSubscription(tierMatrix.logExport),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.exportLogs),
    logActionAudit(ActionsEnum.exportLogs),
    dnsBlocking.exportDnsQueryLogs
);

authenticated.get(
    "/org/:orgId/logs/dns/analytics",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.dnsBlocking),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.viewLogs),
    dnsBlocking.queryDnsAnalytics
);

// AI app governance: app lists, per-role settings and the event log

authenticated.get(
    "/org/:orgId/ai-app-lists",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.aiGovernance),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.listAiAppLists),
    aiGovernance.listAiAppLists
);

authenticated.get(
    "/org/:orgId/ai-app-list/:listId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.aiGovernance),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.getAiAppList),
    aiGovernance.getAiAppList
);

authenticated.put(
    "/org/:orgId/ai-app-list",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.aiGovernance),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.createAiAppList),
    logActionAudit(ActionsEnum.createAiAppList),
    aiGovernance.createAiAppList
);

authenticated.post(
    "/org/:orgId/ai-app-list/:listId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.aiGovernance),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.updateAiAppList),
    logActionAudit(ActionsEnum.updateAiAppList),
    aiGovernance.updateAiAppList
);

authenticated.delete(
    "/org/:orgId/ai-app-list/:listId",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.aiGovernance),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.deleteAiAppList),
    logActionAudit(ActionsEnum.deleteAiAppList),
    aiGovernance.deleteAiAppList
);

authenticated.get(
    "/role/:roleId/ai-governance",
    verifyApiKeyRoleAccess,
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.aiGovernance),
    verifyApiKeyHasAction(ActionsEnum.getRoleAiGovernance),
    aiGovernance.getRoleAiGovernance
);

authenticated.post(
    "/role/:roleId/ai-governance",
    verifyApiKeyRoleAccess,
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.aiGovernance),
    verifyApiKeyHasAction(ActionsEnum.updateRoleAiGovernance),
    logActionAudit(ActionsEnum.updateRoleAiGovernance),
    aiGovernance.updateRoleAiGovernance
);

authenticated.get(
    "/org/:orgId/logs/ai-governance",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.aiGovernance),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.viewLogs),
    aiGovernance.queryAiGovernanceLogs
);

authenticated.get(
    "/org/:orgId/logs/ai-governance/export",
    verifyValidLicense,
    verifyValidSubscription(tierMatrix.aiGovernance),
    verifyValidSubscription(tierMatrix.logExport),
    verifyApiKeyOrgAccess,
    verifyApiKeyHasAction(ActionsEnum.exportLogs),
    logActionAudit(ActionsEnum.exportLogs),
    aiGovernance.exportAiGovernanceLogs
);
