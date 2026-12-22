"use client";

import { CheckboxWithLabel } from "@app/components/ui/checkbox";
import {
    InfoSection,
    InfoSectionContent,
    InfoSections,
    InfoSectionTitle
} from "@app/components/InfoSection";
import { useTranslations } from "next-intl";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { build } from "@server/build";

type PermissionsSelectBoxProps = {
    root?: boolean;
    selectedPermissions: Record<string, boolean>;
    onChange: (updated: Record<string, boolean>) => void;
};

function getActionsCategories(root: boolean) {
    const t = useTranslations();
    const { env } = useEnvContext();

    const actionsByCategory: Record<string, Record<string, string>> = {
        Organization: {
            [t("actionGetOrg")]: "getOrg",
            [t("actionUpdateOrg")]: "updateOrg",
            [t("actionGetOrgUser")]: "getOrgUser",
            [t("actionResetSiteBandwidth")]: "resetSiteBandwidth",
            [t("actionInviteUser")]: "inviteUser",
            [t("actionRemoveInvitation")]: "removeInvitation",
            [t("actionListInvitations")]: "listInvitations",
            [t("actionRemoveUser")]: "removeUser",
            [t("actionListUsers")]: "listUsers",
            [t("updateOrgUser")]: "updateOrgUser",
            [t("createOrgUser")]: "createOrgUser",
            [t("actionApplyBlueprint")]: "applyBlueprint",
            [t("actionListBlueprints")]: "listBlueprints",
            [t("actionGetBlueprint")]: "getBlueprint",
            [t("actionReGenerateSecret")]: "reGenerateSecret"
        },

        Domain: {
            [t("actionListOrgDomains")]: "listOrgDomains",
            [t("actionGetDomain")]: "getDomain",
            [t("actionCreateOrgDomain")]: "createOrgDomain",
            [t("actionUpdateOrgDomain")]: "updateOrgDomain",
            [t("actionDeleteOrgDomain")]: "deleteOrgDomain",
            [t("actionGetDNSRecords")]: "getDNSRecords",
            [t("actionRestartOrgDomain")]: "restartOrgDomain",
            [t("actionListCustomDnsRecords")]: "listCustomDnsRecords",
            [t("actionCreateCustomDnsRecord")]: "createCustomDnsRecord",
            [t("actionUpdateCustomDnsRecord")]: "updateCustomDnsRecord",
            [t("actionDeleteCustomDnsRecord")]: "deleteCustomDnsRecord"
        },

        Redirect: {
            [t("actionCreateRedirect")]: "createRedirect",
            [t("actionDeleteRedirect")]: "deleteRedirect",
            [t("actionGetRedirect")]: "getRedirect",
            [t("actionListRedirects")]: "listRedirects",
            [t("actionUpdateRedirect")]: "updateRedirect"
        },

        Site: {
            [t("actionCreateSite")]: "createSite",
            [t("actionDeleteSite")]: "deleteSite",
            [t("actionGetSite")]: "getSite",
            [t("actionListSites")]: "listSites",
            [t("actionUpdateSite")]: "updateSite",
            [t("actionUpdateSiteApprovals")]: "updateSiteApprovals",
            [t("actionListSiteRoles")]: "listSiteRoles"
        },

        Resource: {
            [t("actionCreateResource")]: "createResource",
            [t("actionDeleteResource")]: "deleteResource",
            [t("actionGetResource")]: "getResource",
            [t("actionListResource")]: "listResources",
            [t("actionUpdateResource")]: "updateResource",
            [t("actionListResourceUsers")]: "listResourceUsers",
            [t("actionSetResourceUsers")]: "setResourceUsers",
            [t("actionSetAllowedResourceRoles")]: "setResourceRoles",
            [t("actionListAllowedResourceRoles")]: "listResourceRoles",
            [t("actionSetResourcePassword")]: "setResourcePassword",
            [t("actionSetResourcePincode")]: "setResourcePincode",
            [t("actionSetResourceHeaderAuth")]: "setResourceHeaderAuth",
            [t("actionSetResourceEmailWhitelist")]: "setResourceWhitelist",
            [t("actionGetResourceEmailWhitelist")]: "getResourceWhitelist",
            [t("actionCreateSiteResource")]: "createSiteResource",
            [t("actionDeleteSiteResource")]: "deleteSiteResource",
            [t("actionGetSiteResource")]: "getSiteResource",
            [t("actionListSiteResources")]: "listSiteResources",
            [t("actionUpdateSiteResource")]: "updateSiteResource",
            [t("actionListResourceAiModels")]: "listResourceAiModels",
            [t("actionSetResourceAiModels")]: "setResourceAiModels",
            [t("actionCreateResourceSessionToken")]:
                "createResourceSessionToken",
            [t("actionCreateResourceMtlsCertificate")]:
                "createResourceMtlsCertificate",
            [t("actionDeleteResourceMtlsCertificate")]:
                "deleteResourceMtlsCertificate",
            [t("actionListResourceMtlsCertificates")]:
                "listResourceMtlsCertificates"
        },

        Target: {
            [t("actionCreateTarget")]: "createTarget",
            [t("actionDeleteTarget")]: "deleteTarget",
            [t("actionGetTarget")]: "getTarget",
            [t("actionListTargets")]: "listTargets",
            [t("actionUpdateTarget")]: "updateTarget"
        },

        Role: {
            [t("actionCreateRole")]: "createRole",
            [t("actionDeleteRole")]: "deleteRole",
            [t("actionGetRole")]: "getRole",
            [t("actionListRole")]: "listRoles",
            [t("actionUpdateRole")]: "updateRole",
            [t("actionGetRoleClientSettings")]: "getRoleClientSettings",
            [t("actionUpdateRoleClientSettings")]: "updateRoleClientSettings",
            [t("actionGetRoleDnsBlocking")]: "getRoleDnsBlocking",
            [t("actionUpdateRoleDnsBlocking")]: "updateRoleDnsBlocking",
            [t("actionListDnsBlockLists")]: "listDnsBlockLists",
            [t("actionGetDnsBlockList")]: "getDnsBlockList",
            [t("actionCreateDnsBlockList")]: "createDnsBlockList",
            [t("actionUpdateDnsBlockList")]: "updateDnsBlockList",
            [t("actionDeleteDnsBlockList")]: "deleteDnsBlockList",
            [t("actionGetDnsBlockPage")]: "getDnsBlockPage",
            [t("actionUpdateDnsBlockPage")]: "updateDnsBlockPage",
            [t("actionGetRoleAiGovernance")]: "getRoleAiGovernance",
            [t("actionUpdateRoleAiGovernance")]: "updateRoleAiGovernance",
            [t("actionListAiAppLists")]: "listAiAppLists",
            [t("actionGetAiAppList")]: "getAiAppList",
            [t("actionCreateAiAppList")]: "createAiAppList",
            [t("actionUpdateAiAppList")]: "updateAiAppList",
            [t("actionDeleteAiAppList")]: "deleteAiAppList",
            [t("actionGetAiGovernanceOverview")]: "getAiGovernanceOverview",
            [t("actionListAllowedRoleResources")]: "listRoleResources",
            [t("actionAddUserRole")]: "addUserRole",
            [t("actionRemoveUserRole")]: "removeUserRole",
            [t("actionAddClientRole")]: "addClientRole",
            [t("actionRemoveClientRole")]: "removeClientRole",
            [t("actionSetClientRoles")]: "setClientRoles"
        },
        "Access Token": {
            [t("actionGenerateAccessToken")]: "generateAccessToken",
            [t("actionDeleteAccessToken")]: "deleteAcessToken",
            [t("actionListAccessTokens")]: "listAccessTokens"
        },

        "Resource Session": {
            [t("actionListResourceSessions")]: "listResourceSessions",
            [t("actionDeleteResourceSession")]: "deleteResourceSession"
        },

        "Resource Rule": {
            [t("actionCreateResourceRule")]: "createResourceRule",
            [t("actionDeleteResourceRule")]: "deleteResourceRule",
            [t("actionListResourceRules")]: "listResourceRules",
            [t("actionUpdateResourceRule")]: "updateResourceRule"
        },

        "Resource Policy": {
            [t("actionListResourcePolicies")]: "listResourcePolicies",
            [t("actionCreateResourcePolicy")]: "createResourcePolicy",
            [t("actionGetResourcePolicy")]: "getResourcePolicy",
            [t("actionUpdateResourcePolicy")]: "updateResourcePolicy",
            [t("actionDeleteResourcePolicy")]: "deleteResourcePolicy",
            [t("actionSetResourcePolicyUsers")]: "setResourcePolicyUsers",
            [t("actionSetResourcePolicyRoles")]: "setResourcePolicyRoles",
            [t("actionSetResourcePolicyPassword")]: "setResourcePolicyPassword",
            [t("actionSetResourcePolicyPincode")]: "setResourcePolicyPincode",
            [t("actionSetResourcePolicyHeaderAuth")]:
                "setResourcePolicyHeaderAuth",
            [t("actionSetResourcePolicyWhitelist")]:
                "setResourcePolicyWhitelist",
            [t("actionSetResourcePolicyRules")]: "setResourcePolicyRules"
        },

        Client: {
            [t("actionCreateClient")]: "createClient",
            [t("actionDeleteClient")]: "deleteClient",
            [t("actionArchiveClient")]: "archiveClient",
            [t("actionUnarchiveClient")]: "unarchiveClient",
            [t("actionBlockClient")]: "blockClient",
            [t("actionUnblockClient")]: "unblockClient",
            [t("actionUpdateClient")]: "updateClient",
            [t("actionListClients")]: "listClients",
            [t("actionGetClient")]: "getClient"
        },

        Logs: {
            [t("actionExportLogs")]: "exportLogs",
            [t("actionViewLogs")]: "viewLogs"
        },

        Label: {
            [t("actionListOrgLabels")]: "listOrgLabels",
            [t("actionCreateOrgLabel")]: "createOrgLabel",
            [t("actionUpdateOrgLabel")]: "updateOrgLabel",
            [t("actionDeleteOrgLabel")]: "deleteOrgLabel",
            [t("actionAttachLabelToItem")]: "attachLabelToItem",
            [t("actionDetachLabelFromItem")]: "detachLabelFromItem"
        },

        "Event Streaming": {
            [t("actionCreateEventStreamingDestination")]:
                "createEventStreamingDestination",
            [t("actionUpdateEventStreamingDestination")]:
                "updateEventStreamingDestination",
            [t("actionDeleteEventStreamingDestination")]:
                "deleteEventStreamingDestination",
            [t("actionListEventStreamingDestinations")]:
                "listEventStreamingDestinations"
        },

        "Alert Rule": {
            [t("actionCreateAlertRule")]: "createAlertRule",
            [t("actionUpdateAlertRule")]: "updateAlertRule",
            [t("actionDeleteAlertRule")]: "deleteAlertRule",
            [t("actionGetAlertRule")]: "getAlertRule",
            [t("actionListAlertRules")]: "listAlertRules"
        },

        "Health Check": {
            [t("actionCreateHealthCheck")]: "createHealthCheck",
            [t("actionUpdateHealthCheck")]: "updateHealthCheck",
            [t("actionDeleteHealthCheck")]: "deleteHealthCheck",
            [t("actionListHealthChecks")]: "listHealthChecks"
        },

        "Site Provisioning Key": {
            [t("actionCreateSiteProvisioningKey")]: "createSiteProvisioningKey",
            [t("actionListSiteProvisioningKeys")]: "listSiteProvisioningKeys",
            [t("actionUpdateSiteProvisioningKey")]: "updateSiteProvisioningKey",
            [t("actionDeleteSiteProvisioningKey")]: "deleteSiteProvisioningKey"
        },

        "AI Provider": {
            [t("actionCreateAiProvider")]: "createAiProvider",
            [t("actionDeleteAiProvider")]: "deleteAiProvider",
            [t("actionGetAiProvider")]: "getAiProvider",
            [t("actionListAiProviders")]: "listAiProviders",
            [t("actionUpdateAiProvider")]: "updateAiProvider"
        },

        "AI Model": {
            [t("actionCreateAiModel")]: "createAiModel",
            [t("actionDeleteAiModel")]: "deleteAiModel",
            [t("actionGetAiModel")]: "getAiModel",
            [t("actionListAiModels")]: "listAiModels",
            [t("actionUpdateAiModel")]: "updateAiModel"
        },

        "AI Budget": {
            [t("actionCreateAiBudget")]: "createAiBudget",
            [t("actionDeleteAiBudget")]: "deleteAiBudget",
            [t("actionGetAiBudget")]: "getAiBudget",
            [t("actionListAiBudgets")]: "listAiBudgets",
            [t("actionUpdateAiBudget")]: "updateAiBudget"
        },

        "AI Guardrail": {
            [t("actionCreateAiGuardrail")]: "createAiGuardrail",
            [t("actionDeleteAiGuardrail")]: "deleteAiGuardrail",
            [t("actionGetAiGuardrail")]: "getAiGuardrail",
            [t("actionListAiGuardrails")]: "listAiGuardrails",
            [t("actionUpdateAiGuardrail")]: "updateAiGuardrail"
        },

        "Virtual API Key": {
            [t("actionCreateVirtualApiKey")]: "createVirtualApiKey",
            [t("actionDeleteVirtualApiKey")]: "deleteVirtualApiKey",
            [t("actionGetVirtualApiKey")]: "getVirtualApiKey",
            [t("actionListVirtualApiKeys")]: "listVirtualApiKeys",
            [t("actionUpdateVirtualApiKey")]: "updateVirtualApiKey"
        }
    };

    if (build !== "oss") {
        actionsByCategory["Remote Node"] = {
            [t("actionCreateRemoteExitNode")]: "createRemoteExitNode",
            [t("actionListRemoteExitNodes")]: "listRemoteExitNode",
            [t("actionGetRemoteExitNode")]: "getRemoteExitNode",
            [t("actionDeleteRemoteExitNode")]: "deleteRemoteExitNode"
        };

        actionsByCategory["Login Page"] = {
            [t("actionGetLoginPageBranding")]: "getLoginPage",
            [t("actionUpdateLoginPageBranding")]: "updateLoginPage",
            [t("actionDeleteLoginPageBranding")]: "deleteLoginPage"
        };
    }

    if (root || build === "saas" || env.app.identityProviderMode === "org") {
        actionsByCategory["Identity Provider (IDP)"] = {
            [t("actionCreateIdp")]: "createIdp",
            [t("actionUpdateIdp")]: "updateIdp",
            [t("actionDeleteIdp")]: "deleteIdp",
            [t("actionListIdps")]: "listIdps",
            [t("actionGetIdp")]: "getIdp"
        };
    }

    if (root) {
        actionsByCategory["Organization"] = {
            [t("actionListOrgs")]: "listOrgs",
            [t("actionCheckOrgId")]: "checkOrgId",
            [t("actionCreateOrg")]: "createOrg",
            [t("actionDeleteOrg")]: "deleteOrg",
            [t("actionListApiKeys")]: "listApiKeys",
            [t("actionListApiKeyActions")]: "listApiKeyActions",
            [t("actionSetApiKeyActions")]: "setApiKeyActions",
            [t("actionCreateApiKey")]: "createApiKey",
            [t("actionDeleteApiKey")]: "deleteApiKey",
            ...actionsByCategory["Organization"]
        };

        actionsByCategory["Identity Provider (IDP)"][t("actionCreateIdpOrg")] =
            "createIdpOrg";
        actionsByCategory["Identity Provider (IDP)"][t("actionDeleteIdpOrg")] =
            "deleteIdpOrg";
        actionsByCategory["Identity Provider (IDP)"][t("actionListIdpOrgs")] =
            "listIdpOrgs";
        actionsByCategory["Identity Provider (IDP)"][t("actionUpdateIdpOrg")] =
            "updateIdpOrg";
        actionsByCategory["User"] = {
            [t("actionUpdateUser")]: "updateUser",
            [t("actionGetUser")]: "getUser"
        };

        if (build !== "saas" && env.flags.enableApiCreateUserSessions) {
            actionsByCategory["User"][t("actionCreateUserSession")] =
                "createUserSession";
        }

        if (build === "saas") {
            actionsByCategory["SAAS"] = {
                ["Send Usage Notification Email"]: "sendUsageNotification"
            };
        }
    }

    return actionsByCategory;
}

export default function PermissionsSelectBox({
    root,
    selectedPermissions,
    onChange
}: PermissionsSelectBoxProps) {
    const actionsByCategory = getActionsCategories(root ?? false);

    const togglePermission = (key: string, checked: boolean) => {
        onChange({
            ...selectedPermissions,
            [key]: checked
        });
    };

    const areAllCheckedInCategory = (actions: Record<string, string>) => {
        return Object.values(actions).every(
            (action) => selectedPermissions[action]
        );
    };

    const toggleAllInCategory = (
        actions: Record<string, string>,
        value: boolean
    ) => {
        const updated = { ...selectedPermissions };
        Object.values(actions).forEach((action) => {
            updated[action] = value;
        });
        onChange(updated);
    };

    const allActions = Object.values(actionsByCategory).flatMap(Object.values);
    const allPermissionsChecked = allActions.every(
        (action) => selectedPermissions[action]
    );

    const toggleAllPermissions = (checked: boolean) => {
        const updated: Record<string, boolean> = {};
        allActions.forEach((action) => {
            updated[action] = checked;
        });
        onChange(updated);
    };

    const t = useTranslations();

    return (
        <>
            <div className="mb-4">
                <CheckboxWithLabel
                    variant="outlinePrimarySquare"
                    id="toggle-all-permissions"
                    label={t("permissionsAllowAll")}
                    checked={allPermissionsChecked}
                    onCheckedChange={(checked) =>
                        toggleAllPermissions(checked as boolean)
                    }
                />
            </div>
            <InfoSections cols={5}>
                {Object.entries(actionsByCategory).map(
                    ([category, actions]) => {
                        const allChecked = areAllCheckedInCategory(actions);
                        return (
                            <InfoSection key={category}>
                                <InfoSectionTitle>{category}</InfoSectionTitle>
                                <InfoSectionContent>
                                    <div className="space-y-2">
                                        <CheckboxWithLabel
                                            variant="outlinePrimarySquare"
                                            id={`toggle-all-${category}`}
                                            label={t("allowAll")}
                                            checked={allChecked}
                                            onCheckedChange={(checked) =>
                                                toggleAllInCategory(
                                                    actions,
                                                    checked as boolean
                                                )
                                            }
                                        />
                                        {Object.entries(actions).map(
                                            ([label, value]) => (
                                                <CheckboxWithLabel
                                                    variant="outlineSquare"
                                                    key={value}
                                                    id={value}
                                                    label={label}
                                                    checked={
                                                        !!selectedPermissions[
                                                            value
                                                        ]
                                                    }
                                                    onCheckedChange={(
                                                        checked
                                                    ) =>
                                                        togglePermission(
                                                            value,
                                                            checked as boolean
                                                        )
                                                    }
                                                />
                                            )
                                        )}
                                    </div>
                                </InfoSectionContent>
                            </InfoSection>
                        );
                    }
                )}
            </InfoSections>
        </>
    );
}
