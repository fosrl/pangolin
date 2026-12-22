import { Request } from "express";
import { db } from "@server/db";
import { userActions, roleActions } from "@server/db";
import { and, eq, inArray } from "drizzle-orm";
import createHttpError from "http-errors";
import HttpCode from "@server/types/HttpCode";
import { getUserOrgRoleIds } from "@server/lib/userOrgRoles";
import logger from "@server/logger";

export enum ActionsEnum {
    createOrgUser = "createOrgUser",
    listOrgs = "listOrgs",
    listUserOrgs = "listUserOrgs",
    createOrg = "createOrg",
    // deleteOrg = "deleteOrg",
    getOrg = "getOrg",
    updateOrg = "updateOrg",
    deleteOrg = "deleteOrg",
    createSite = "createSite",
    deleteSite = "deleteSite",
    getSite = "getSite",
    listSites = "listSites",
    updateSite = "updateSite",
    updateSiteApprovals = "updateSiteApprovals",
    restartSite = "restartSite",
    resetSiteBandwidth = "resetSiteBandwidth",
    reGenerateSecret = "reGenerateSecret",
    createResource = "createResource",
    deleteResource = "deleteResource",
    getResource = "getResource",
    listResources = "listResources",
    updateResource = "updateResource",
    createTarget = "createTarget",
    deleteTarget = "deleteTarget",
    getTarget = "getTarget",
    listTargets = "listTargets",
    updateTarget = "updateTarget",
    createRole = "createRole",
    deleteRole = "deleteRole",
    getRole = "getRole",
    listRoles = "listRoles",
    updateRole = "updateRole",
    getRoleClientSettings = "getRoleClientSettings",
    updateRoleClientSettings = "updateRoleClientSettings",
    getRoleDnsBlocking = "getRoleDnsBlocking",
    updateRoleDnsBlocking = "updateRoleDnsBlocking",
    listDnsBlockLists = "listDnsBlockLists",
    getDnsBlockList = "getDnsBlockList",
    createDnsBlockList = "createDnsBlockList",
    updateDnsBlockList = "updateDnsBlockList",
    deleteDnsBlockList = "deleteDnsBlockList",
    getDnsBlockPage = "getDnsBlockPage",
    updateDnsBlockPage = "updateDnsBlockPage",
    getRoleAiGovernance = "getRoleAiGovernance",
    updateRoleAiGovernance = "updateRoleAiGovernance",
    listAiAppLists = "listAiAppLists",
    getAiAppList = "getAiAppList",
    createAiAppList = "createAiAppList",
    updateAiAppList = "updateAiAppList",
    deleteAiAppList = "deleteAiAppList",
    getAiGovernanceOverview = "getAiGovernanceOverview",
    inviteUser = "inviteUser",
    listInvitations = "listInvitations",
    removeInvitation = "removeInvitation",
    removeUser = "removeUser",
    listUsers = "listUsers",
    listSiteRoles = "listSiteRoles",
    listResourceRoles = "listResourceRoles",
    setResourceUsers = "setResourceUsers",
    setResourceRoles = "setResourceRoles",
    listResourceUsers = "listResourceUsers",
    listResourceAiModels = "listResourceAiModels",
    setResourceAiModels = "setResourceAiModels",
    // removeRoleSite = "removeRoleSite",
    // addRoleAction = "addRoleAction",
    // removeRoleAction = "removeRoleAction",
    // listRoleSites = "listRoleSites",
    listRoleResources = "listRoleResources",
    // listRoleActions = "listRoleActions",
    addUserRole = "addUserRole",
    removeUserRole = "removeUserRole",
    setUserOrgRoles = "setUserOrgRoles",
    addClientRole = "addClientRole",
    removeClientRole = "removeClientRole",
    setClientRoles = "setClientRoles",
    // addUserSite = "addUserSite",
    // addUserAction = "addUserAction",
    // removeUserAction = "removeUserAction",
    // removeUserSite = "removeUserSite",
    getOrgUser = "getOrgUser",
    updateUser = "updateUser",
    getUser = "getUser",
    setResourcePassword = "setResourcePassword",
    setResourcePincode = "setResourcePincode",
    setResourceHeaderAuth = "setResourceHeaderAuth",
    setResourceWhitelist = "setResourceWhitelist",
    getResourceWhitelist = "getResourceWhitelist",
    generateAccessToken = "generateAccessToken",
    createResourceSessionToken = "createResourceSessionToken",
    deleteAcessToken = "deleteAcessToken",
    listAccessTokens = "listAccessTokens",
    createResourceRule = "createResourceRule",
    deleteResourceRule = "deleteResourceRule",
    listResourceRules = "listResourceRules",
    updateResourceRule = "updateResourceRule",
    createResourceMtlsCertificate = "createResourceMtlsCertificate",
    deleteResourceMtlsCertificate = "deleteResourceMtlsCertificate",
    listResourceMtlsCertificates = "listResourceMtlsCertificates",
    createSiteResource = "createSiteResource",
    deleteSiteResource = "deleteSiteResource",
    getSiteResource = "getSiteResource",
    listSiteResources = "listSiteResources",
    updateSiteResource = "updateSiteResource",
    createClient = "createClient",
    deleteClient = "deleteClient",
    archiveClient = "archiveClient",
    unarchiveClient = "unarchiveClient",
    blockClient = "blockClient",
    unblockClient = "unblockClient",
    updateClient = "updateClient",
    listClients = "listClients",
    getClient = "getClient",
    listOrgDomains = "listOrgDomains",
    getDomain = "getDomain",
    updateOrgDomain = "updateOrgDomain",
    getDNSRecords = "getDNSRecords",
    createNewt = "createNewt",
    createOlm = "createOlm",
    createIdp = "createIdp",
    createUserSession = "createUserSession",
    updateIdp = "updateIdp",
    deleteIdp = "deleteIdp",
    listIdps = "listIdps",
    getIdp = "getIdp",
    createIdpOrg = "createIdpOrg",
    deleteIdpOrg = "deleteIdpOrg",
    listIdpOrgs = "listIdpOrgs",
    updateIdpOrg = "updateIdpOrg",
    checkOrgId = "checkOrgId",
    createApiKey = "createApiKey",
    deleteApiKey = "deleteApiKey",
    setApiKeyActions = "setApiKeyActions",
    setApiKeyOrgs = "setApiKeyOrgs",
    listApiKeyActions = "listApiKeyActions",
    listApiKeys = "listApiKeys",
    getApiKey = "getApiKey",
    createSiteProvisioningKey = "createSiteProvisioningKey",
    listSiteProvisioningKeys = "listSiteProvisioningKeys",
    updateSiteProvisioningKey = "updateSiteProvisioningKey",
    deleteSiteProvisioningKey = "deleteSiteProvisioningKey",
    getCertificate = "getCertificate",
    restartCertificate = "restartCertificate",
    billing = "billing",
    createOrgDomain = "createOrgDomain",
    deleteOrgDomain = "deleteOrgDomain",
    restartOrgDomain = "restartOrgDomain",
    listCustomDnsRecords = "listCustomDnsRecords",
    createCustomDnsRecord = "createCustomDnsRecord",
    updateCustomDnsRecord = "updateCustomDnsRecord",
    deleteCustomDnsRecord = "deleteCustomDnsRecord",
    createRemoteExitNode = "createRemoteExitNode",
    updateRemoteExitNode = "updateRemoteExitNode",
    getRemoteExitNode = "getRemoteExitNode",
    listRemoteExitNode = "listRemoteExitNode",
    deleteRemoteExitNode = "deleteRemoteExitNode",
    updateOrgUser = "updateOrgUser",
    createLoginPage = "createLoginPage",
    updateLoginPage = "updateLoginPage",
    getLoginPage = "getLoginPage",
    deleteLoginPage = "deleteLoginPage",
    listBlueprints = "listBlueprints",
    getBlueprint = "getBlueprint",
    applyBlueprint = "applyBlueprint",
    viewLogs = "viewLogs",
    exportLogs = "exportLogs",
    listApprovals = "listApprovals",
    updateApprovals = "updateApprovals",
    listResourceSessions = "listResourceSessions",
    deleteResourceSession = "deleteResourceSession",
    signSshKey = "signSshKey",
    createEventStreamingDestination = "createEventStreamingDestination",
    updateEventStreamingDestination = "updateEventStreamingDestination",
    deleteEventStreamingDestination = "deleteEventStreamingDestination",
    listEventStreamingDestinations = "listEventStreamingDestinations",
    createAlertRule = "createAlertRule",
    updateAlertRule = "updateAlertRule",
    deleteAlertRule = "deleteAlertRule",
    testAlertRule = "testAlertRule",
    listAlertRules = "listAlertRules",
    listOrgLabels = "listOrgLabels",
    createOrgLabel = "createOrgLabel",
    updateOrgLabel = "updateOrgLabel",
    deleteOrgLabel = "deleteOrgLabel",
    attachLabelToItem = "attachLabelToItem",
    detachLabelFromItem = "detachLabelFromItem",
    getAlertRule = "getAlertRule",
    createHealthCheck = "createHealthCheck",
    updateHealthCheck = "updateHealthCheck",
    deleteHealthCheck = "deleteHealthCheck",
    listHealthChecks = "listHealthChecks",
    createBrowserGatewayTarget = "createBrowserGatewayTarget",
    updateBrowserGatewayTarget = "updateBrowserGatewayTarget",
    deleteBrowserGatewayTarget = "deleteBrowserGatewayTarget",
    getBrowserGatewayTarget = "getBrowserGatewayTarget",
    listBrowserGatewayTargets = "listBrowserGatewayTargets",
    listResourcePolicies = "listResourcePolicies",
    getResourcePolicy = "getResourcePolicy",
    createResourcePolicy = "createResourcePolicy",
    updateResourcePolicy = "updateResourcePolicy",
    deleteResourcePolicy = "deleteResourcePolicy",
    listResourcePolicyRoles = "listResourcePolicyRoles",
    setResourcePolicyRoles = "setResourcePolicyRoles",
    listResourcePolicyUsers = "listResourcePolicyUsers",
    setResourcePolicyUsers = "setResourcePolicyUsers",
    setResourcePolicyPassword = "setResourcePolicyPassword",
    setResourcePolicyPincode = "setResourcePolicyPincode",
    setResourcePolicyHeaderAuth = "setResourcePolicyHeaderAuth",
    setResourcePolicyWhitelist = "setResourcePolicyWhitelist",
    setResourcePolicyRules = "setResourcePolicyRules",
    createOrgWideLauncherView = "createOrgWideLauncherView",
    createAiProvider = "createAiProvider",
    deleteAiProvider = "deleteAiProvider",
    getAiProvider = "getAiProvider",
    listAiProviders = "listAiProviders",
    updateAiProvider = "updateAiProvider",
    createAiModel = "createAiModel",
    deleteAiModel = "deleteAiModel",
    getAiModel = "getAiModel",
    listAiModels = "listAiModels",
    updateAiModel = "updateAiModel",
    createAiBudget = "createAiBudget",
    deleteAiBudget = "deleteAiBudget",
    getAiBudget = "getAiBudget",
    listAiBudgets = "listAiBudgets",
    updateAiBudget = "updateAiBudget",
    createAiGuardrail = "createAiGuardrail",
    deleteAiGuardrail = "deleteAiGuardrail",
    getAiGuardrail = "getAiGuardrail",
    listAiGuardrails = "listAiGuardrails",
    updateAiGuardrail = "updateAiGuardrail",
    createVirtualApiKey = "createVirtualApiKey",
    deleteVirtualApiKey = "deleteVirtualApiKey",
    getVirtualApiKey = "getVirtualApiKey",
    listVirtualApiKeys = "listVirtualApiKeys",
    updateVirtualApiKey = "updateVirtualApiKey",
    createRedirect = "createRedirect",
    deleteRedirect = "deleteRedirect",
    getRedirect = "getRedirect",
    listRedirects = "listRedirects",
    updateRedirect = "updateRedirect"
}

export async function userHasOrgAction(
    userId: string,
    orgId: string,
    actionId: string,
    roleIds?: number[]
): Promise<boolean> {
    const userOrgRoleIds = roleIds ?? (await getUserOrgRoleIds(userId, orgId));

    if (userOrgRoleIds.length > 0) {
        const [roleAction] = await db
            .select({ actionId: roleActions.actionId })
            .from(roleActions)
            .where(
                and(
                    eq(roleActions.actionId, actionId),
                    inArray(roleActions.roleId, userOrgRoleIds),
                    eq(roleActions.orgId, orgId)
                )
            )
            .limit(1);
        if (roleAction) return true;
    }

    const [userAction] = await db
        .select({ actionId: userActions.actionId })
        .from(userActions)
        .where(
            and(
                eq(userActions.userId, userId),
                eq(userActions.actionId, actionId),
                eq(userActions.orgId, orgId)
            )
        )
        .limit(1);
    return !!userAction;
}

export async function checkUserActionPermission(
    actionId: string,
    req: Request
): Promise<boolean> {
    const userId = req.user?.userId;

    if (!userId) {
        throw createHttpError(HttpCode.UNAUTHORIZED, "User not authenticated");
    }

    if (!req.userOrgId) {
        throw createHttpError(
            HttpCode.BAD_REQUEST,
            "Organization ID is required"
        );
    }

    try {
        let userOrgRoleIds = req.userOrgRoleIds;

        if (userOrgRoleIds === undefined) {
            userOrgRoleIds = await getUserOrgRoleIds(userId, req.userOrgId!);
            if (userOrgRoleIds.length === 0) {
                throw createHttpError(
                    HttpCode.FORBIDDEN,
                    "User does not have access to this organization"
                );
            }
        }

        return await userHasOrgAction(
            userId,
            req.userOrgId!,
            actionId,
            userOrgRoleIds
        );
    } catch (error) {
        console.error("Error checking user action permission:", error);
        throw createHttpError(
            HttpCode.INTERNAL_SERVER_ERROR,
            "Error checking action permission"
        );
    }
}
