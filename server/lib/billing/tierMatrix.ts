import { Tier } from "@server/types/Tiers";

export enum TierFeature {
    OrgOidc = "orgOidc",
    LoginPageDomain = "loginPageDomain", // handle downgrade by removing custom domain
    DeviceApprovals = "deviceApprovals", // handle downgrade by disabling device approvals
    LoginPageBranding = "loginPageBranding", // handle downgrade by setting to default branding
    LogExport = "logExport",
    AccessLogs = "accessLogs", // set the retention period to none on downgrade
    ActionLogs = "actionLogs", // set the retention period to none on downgrade
    ConnectionLogs = "connectionLogs",
    AISessionLogs = "aiSessionLogs",
    SSHSessionLogs = "sshSessionLogs",
    MaintenancePage = "maintenancePage", // handle downgrade
    DevicePosture = "devicePosture",
    TwoFactorEnforcement = "twoFactorEnforcement", // handle downgrade by setting to optional
    SessionDurationPolicies = "sessionDurationPolicies", // handle downgrade by setting to default duration
    PasswordExpirationPolicies = "passwordExpirationPolicies", // handle downgrade by setting to default duration
    AutoProvisioning = "autoProvisioning", // handle downgrade by disabling auto provisioning
    IdpAPIIntegration = "idpAPIIntegration", // directory sync and JIT group fetching, handle downgrade by skipping both (no data change needed)
    SessionRevalidation = "sessionRevalidation", // handle downgrade by disabling session revalidation
    FullRbac = "fullRbac",
    SiteProvisioningKeys = "siteProvisioningKeys", // handle downgrade by revoking keys if needed
    SIEM = "siem", // handle downgrade by disabling SIEM integrations
    DomainNamespaces = "domainNamespaces", // handle downgrade by disabling the resources that use a provided domain
    StandaloneHealthChecks = "standaloneHealthChecks",
    AlertingRules = "alertingRules",
    WildcardSubdomain = "wildcardSubdomain",
    NewtAutoUpdate = "newtAutoUpdate",
    ResourcePolicies = "resourcePolicies",
    RoleBasedSSHControls = "roleBasedSSHControls",
    CustomDnsRecords = "customDnsRecords", // handle downgrade by disabling custom DNS records
    ResourceSessions = "resourceSessions",
    ClientSettings = "clientSettings", // handle downgrade by returning no settings (checked when resolving them)
    DnsBlocking = "dnsBlocking", // handle downgrade by sending clients an empty blocklist and setting log retention to none
    FixedExitNodes = "fixedExitNodes", // handle downgrade by turning off requireFixedExitNode on the org's sites
    AiGovernance = "aiGovernance", // regulating AI apps (blocking is free); handle downgrade by dropping regulated apps from the AI policy (checked when resolving it) and turning off the AI governance log
    AiSecretsDetection = "aiSecretsDetection" // handle downgrade by dropping secrets detection from the AI policy (checked when resolving it)
}

export const tierMatrix: Record<TierFeature, Tier[]> = {
    [TierFeature.OrgOidc]: ["tier1", "tier2", "tier3", "enterprise"],
    [TierFeature.LoginPageDomain]: ["tier1", "tier2", "tier3", "enterprise"],
    [TierFeature.DeviceApprovals]: ["tier1", "tier3", "enterprise"],
    [TierFeature.LoginPageBranding]: ["tier1", "tier3", "enterprise"],
    [TierFeature.LogExport]: ["tier3", "enterprise"],
    [TierFeature.AccessLogs]: ["tier2", "tier3", "enterprise"],
    [TierFeature.ActionLogs]: ["tier2", "tier3", "enterprise"],
    [TierFeature.ConnectionLogs]: ["tier2", "tier3", "enterprise"],
    [TierFeature.AISessionLogs]: ["tier2", "tier3", "enterprise"],
    [TierFeature.SSHSessionLogs]: ["tier2", "tier3", "enterprise"],
    [TierFeature.MaintenancePage]: ["tier1", "tier2", "tier3", "enterprise"],
    [TierFeature.DevicePosture]: ["tier2", "tier3", "enterprise"],
    [TierFeature.TwoFactorEnforcement]: [
        "tier1",
        "tier2",
        "tier3",
        "enterprise"
    ],
    [TierFeature.SessionDurationPolicies]: [
        "tier1",
        "tier2",
        "tier3",
        "enterprise"
    ],
    [TierFeature.PasswordExpirationPolicies]: [
        "tier1",
        "tier2",
        "tier3",
        "enterprise"
    ],
    [TierFeature.AutoProvisioning]: ["tier1", "tier3", "enterprise"],
    [TierFeature.IdpAPIIntegration]: ["tier1", "tier3", "enterprise"],
    [TierFeature.SessionRevalidation]: ["tier1", "tier3", "enterprise"],
    [TierFeature.FullRbac]: ["tier1", "tier2", "tier3", "enterprise"],
    [TierFeature.SiteProvisioningKeys]: ["tier3", "enterprise"],
    [TierFeature.SIEM]: ["enterprise"],
    [TierFeature.DomainNamespaces]: ["tier1", "tier2", "tier3", "enterprise"],
    [TierFeature.StandaloneHealthChecks]: ["tier3", "enterprise"],
    [TierFeature.AlertingRules]: ["tier3", "enterprise"],
    [TierFeature.WildcardSubdomain]: ["tier1", "tier2", "tier3", "enterprise"],
    [TierFeature.NewtAutoUpdate]: ["tier1", "tier2", "tier3", "enterprise"],
    [TierFeature.ResourcePolicies]: ["tier3", "enterprise"],
    [TierFeature.RoleBasedSSHControls]: ["tier3", "enterprise"],
    [TierFeature.CustomDnsRecords]: ["tier1", "tier2", "tier3", "enterprise"],
    [TierFeature.ResourceSessions]: ["tier2", "tier3", "enterprise"],
    [TierFeature.ClientSettings]: ["tier3", "enterprise"],
    [TierFeature.DnsBlocking]: ["tier3", "enterprise"],
    [TierFeature.FixedExitNodes]: ["tier1", "tier2", "tier3", "enterprise"],
    [TierFeature.AiGovernance]: ["tier3", "enterprise"],
    [TierFeature.AiSecretsDetection]: ["tier3", "enterprise"]
};
