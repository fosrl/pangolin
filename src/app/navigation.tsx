import { SidebarNavItem } from "@app/components/SidebarNav";
import { Env } from "@app/lib/types/env";
import { build } from "@server/build";
import {
    AppWindow,
    BellRing,
    Bot,
    BotOff,
    Boxes,
    Building2,
    Building2Icon,
    Cable,
    ChartLine,
    Cookie,
    Coins,
    CreditCard,
    Fingerprint,
    Globe,
    Radar,
    KeyRound,
    Laptop,
    LayoutGrid,
    Link as LinkIcon,
    Logs,
    MessagesSquare,
    MonitorUp,
    Network,
    Plug,
    ReceiptText,
    Repeat,
    ScanEye,
    Server,
    Settings,
    ShieldIcon,
    Sparkles,
    SquareMousePointer,
    SquareTerminal,
    TagIcon,
    TicketCheck,
    Unplug,
    User,
    UserCheck,
    UserCog,
    Users,
    Waypoints,
    MonitorSmartphone,
    ShieldBan
} from "lucide-react";

export type SidebarNavSection = {
    // Added from 'dev' branch
    heading: string;
    items: SidebarNavItem[];
};

export type OrgNavSectionsOptions = {
    isPrimaryOrg?: boolean;
    isServerAdmin?: boolean;
};

// Merged from 'user-management-and-resources' branch
export const orgLangingNavItems = (env?: Env): SidebarNavItem[] => [
    {
        title: "sidebarAccount",
        href: "/{orgId}",
        icon: <LayoutGrid className="size-4 flex-none" />
    },
    ...(!env?.flags.disableVirtualApiKeysUi
        ? [
              {
                  title: "sidebarMyApiKeys",
                  href: "/{orgId}/keys",
                  icon: <KeyRound className="size-4 flex-none" />
              }
          ]
        : [])
];

export const orgNavSections = (
    env?: Env,
    options?: OrgNavSectionsOptions
): SidebarNavSection[] => [
    {
        heading: "sidebarOverview",
        items: [
            {
                title: "resourceSidebarLauncherTitle",
                href: "/{orgId}",
                icon: <LayoutGrid className="size-4 flex-none" />,
                exact: true
            },
            ...(options?.isServerAdmin
                ? [
                      {
                          title: "serverAdmin",
                          href: "/admin",
                          icon: <Server className="size-4 flex-none" />,
                          exact: true
                      }
                  ]
                : [])
        ]
    },
    {
        heading: "network",
        items: [
            {
                title: "sidebarSites",
                href: "/{orgId}/settings/sites",
                icon: <Plug className="size-4 flex-none" />,
                ...(!env?.flags.disableEnterpriseFeatures
                    ? {
                          items: [
                              {
                                  title: "sidebarAllSites",
                                  href: "/{orgId}/settings/sites",
                                  icon: <Plug className="size-4 flex-none" />
                              },
                              {
                                  title: "sidebarProvisioning",
                                  href: "/{orgId}/settings/provisioning",
                                  icon: <Boxes className="size-4 flex-none" />
                              }
                          ]
                      }
                    : {})
            },
            {
                title: "sidebarPublicResources",
                href: "/{orgId}/settings/resources/public",
                icon: <AppWindow className="size-4 flex-none" />,
                items: [
                    {
                        title: "sidebarAllResources",
                        href: "/{orgId}/settings/resources/public",
                        icon: <Waypoints className="size-4 flex-none" />
                    },
                    ...(!env?.flags.disableEnterpriseFeatures
                        ? [
                              {
                                  title: "sidebarResourceSessions",
                                  href: "/{orgId}/settings/access/resource-sessions",
                                  icon: <Cookie className="size-4 flex-none" />
                              }
                          ]
                        : []),
                    {
                        title: "sidebarShareableLinks",
                        href: "/{orgId}/settings/share-links",
                        icon: <LinkIcon className="size-4 flex-none" />
                    },
                    ...(!env?.flags.disableEnterpriseFeatures
                        ? [
                              {
                                  title: "sidebarPolicies",
                                  href: "/{orgId}/settings/policies/resources/public",
                                  icon: (
                                      <ShieldIcon className="size-4 flex-none" />
                                  )
                              }
                          ]
                        : [])
                ]
            },
            {
                title: "sidebarPrivateResources",
                href: "/{orgId}/settings/resources/private",
                icon: <Network className="size-4 flex-none" />
            },
            {
                title: "sidebarClients",
                icon: <MonitorSmartphone className="size-4 flex-none" />,
                items: [
                    {
                        href: "/{orgId}/settings/clients/user",
                        title: "sidebarUserDevices",
                        icon: <Laptop className="size-4 flex-none" />
                    },
                    {
                        href: "/{orgId}/settings/clients/machine",
                        title: "sidebarMachineClients",
                        icon: <Server className="size-4 flex-none" />
                    }
                ]
            },
            {
                title: "sidebarDomains",
                href: "/{orgId}/settings/domains",
                icon: <Globe className="size-4 flex-none" />
            },
            {
                title: "sidebarRedirects",
                href: "/{orgId}/settings/redirects",
                icon: <Repeat className="size-4 flex-none" />
            },
            ...(!env?.flags.disableEnterpriseFeatures
                ? [
                      {
                          title: "sidebarDnsBlocking",
                          href: "/{orgId}/settings/dns-lists",
                          icon: <ShieldBan className="size-4 flex-none" />
                      }
                  ]
                : []),
            ...(env?.flags.usePangolinDns
                ? [
                      {
                          title: "sidebarRemoteExitNodes",
                          href: "/{orgId}/settings/remote-exit-nodes",
                          icon: <Server className="size-4 flex-none" />
                      }
                  ]
                : [])
        ]
    },
    {
        heading: "sidebarTeam",
        items: [
            {
                title: "sidebarUsers",
                href: "/{orgId}/settings/access/users",
                icon: <User className="size-4 flex-none" />,
                items: [
                    {
                        title: "sidebarAllOrgUsers",
                        href: "/{orgId}/settings/access/users",
                        icon: <User className="size-4 flex-none" />
                    },
                    {
                        title: "sidebarInvitations",
                        href: "/{orgId}/settings/access/invitations",
                        icon: <TicketCheck className="size-4 flex-none" />
                    }
                ]
            },
            {
                title: "sidebarRoles",
                href: "/{orgId}/settings/access/roles",
                icon: <Users className="size-4 flex-none" />
            },
            ...(!env?.flags.disableEnterpriseFeatures
                ? [
                      {
                          title: "sidebarApprovals",
                          href: "/{orgId}/settings/access/approvals",
                          icon: <UserCheck className="size-4 flex-none" />
                      }
                  ]
                : []),
            // PaidFeaturesAlert
            ...(!env?.flags.disableEnterpriseFeatures &&
            (build === "saas" ||
                env?.app.identityProviderMode === "org" ||
                (env?.app.identityProviderMode === undefined &&
                    build !== "oss"))
                ? [
                      {
                          title: "sidebarIdentityProviders",
                          href: "/{orgId}/settings/idp",
                          icon: <Fingerprint className="size-4 flex-none" />
                      }
                  ]
                : [])
        ]
    },
    {
        heading: "sidebarAiGateway",
        items: [
            {
                title: "sidebarAiProviders",
                href: "/{orgId}/settings/ai-providers",
                icon: <Sparkles className="size-4 flex-none" />
            },
            {
                title: "sidebarVirtualApiKeys",
                href: "/{orgId}/settings/virtual-api-keys",
                icon: <KeyRound className="size-4 flex-none" />
            },
            ...(!env?.flags.disableEnterpriseFeatures
                ? [
                      {
                          title: "sidebarAiAppLists",
                          href: "/{orgId}/settings/ai-app-lists",
                          icon: <BotOff className="size-4 flex-none" />
                      }
                  ]
                : [])
        ]
    },
    {
        heading: "sidebarOrganization",
        items: [
            {
                title: "sidebarAnalytics",
                icon: <ChartLine className="size-4 flex-none" />,
                items: [
                    {
                        title: "sidebarLogsAnalytics",
                        href: "/{orgId}/settings/logs/analytics",
                        icon: <ChartLine className="size-4 flex-none" />
                    },
                    {
                        title: "sidebarLogsAiUsage",
                        href: "/{orgId}/settings/logs/ai-usage",
                        icon: <Coins className="size-4 flex-none" />
                    },
                    ...(!env?.flags.disableEnterpriseFeatures
                        ? [
                              {
                                  title: "sidebarDnsAnalytics",
                                  href: "/{orgId}/settings/logs/dns-analytics",
                                  icon: (
                                      <ShieldBan className="size-4 flex-none" />
                                  )
                              }
                          ]
                        : [])
                ]
            },
            {
                title: "sidebarLogs",
                icon: <Logs className="size-4 flex-none" />,
                items: [
                    {
                        title: "sidebarLogsRequest",
                        href: "/{orgId}/settings/logs/request",
                        icon: (
                            <SquareMousePointer className="size-4 flex-none" />
                        )
                    },
                    {
                        title: "sidebarLogsAi",
                        href: "/{orgId}/settings/logs/ai",
                        icon: <MessagesSquare className="size-4 flex-none" />
                    },
                    ...(!env?.flags.disableEnterpriseFeatures
                        ? [
                              {
                                  title: "sidebarLogsAccess",
                                  href: "/{orgId}/settings/logs/access",
                                  icon: <ScanEye className="size-4 flex-none" />
                              },
                              {
                                  title: "sidebarLogsAction",
                                  href: "/{orgId}/settings/logs/action",
                                  icon: <Logs className="size-4 flex-none" />
                              },
                              {
                                  title: "sidebarLogsConnection",
                                  href: "/{orgId}/settings/logs/connection",
                                  icon: <Cable className="size-4 flex-none" />
                              },
                              {
                                  title: "sidebarLogsSsh",
                                  href: "/{orgId}/settings/logs/ssh",
                                  icon: (
                                      <SquareTerminal className="size-4 flex-none" />
                                  )
                              },
                              {
                                  title: "sidebarLogsDns",
                                  href: "/{orgId}/settings/logs/dns",
                                  icon: <Radar className="size-4 flex-none" />
                              },
                              {
                                  title: "sidebarLogsAiGovernance",
                                  href: "/{orgId}/settings/logs/ai-governance",
                                  icon: <BotOff className="size-4 flex-none" />
                              },
                              {
                                  title: "sidebarLogsStreaming",
                                  href: "/{orgId}/settings/logs/streaming",
                                  icon: <Unplug className="size-4 flex-none" />
                              }
                          ]
                        : [])
                ]
            },
            {
                title: "sidebarManagement",
                icon: <Building2 className="size-4 flex-none" />,
                items: [
                    ...(!env?.flags.disableEnterpriseFeatures
                        ? [
                              {
                                  title: "sidebarAlerting",
                                  href: "/{orgId}/settings/alerting",
                                  icon: (
                                      <BellRing className="size-4 flex-none" />
                                  )
                              }
                          ]
                        : []),
                    {
                        title: "sidebarBluePrints",
                        href: "/{orgId}/settings/blueprints",
                        icon: <ReceiptText className="size-4 flex-none" />
                    },
                    {
                        title: "sidebarApiKeys",
                        href: "/{orgId}/settings/api-keys",
                        icon: <KeyRound className="size-4 flex-none" />
                    },
                    ...(!env?.flags.disableEnterpriseFeatures
                        ? [
                              {
                                  title: "labels",
                                  href: "/{orgId}/settings/labels",
                                  icon: <TagIcon className="size-4 flex-none" />
                              }
                          ]
                        : [])
                ]
            },
            ...(build === "saas" && options?.isPrimaryOrg
                ? [
                      {
                          title: "sidebarBillingAndLicenses",
                          icon: <CreditCard className="size-4 flex-none" />,
                          items: [
                              {
                                  title: "sidebarBilling",
                                  href: "/{orgId}/settings/billing",
                                  icon: (
                                      <CreditCard className="size-4 flex-none" />
                                  )
                              },
                              {
                                  title: "sidebarEnterpriseLicenses",
                                  href: "/{orgId}/settings/license",
                                  icon: (
                                      <TicketCheck className="size-4 flex-none" />
                                  )
                              }
                          ]
                      }
                  ]
                : []),
            {
                title: "sidebarSettings",
                href: "/{orgId}/settings/general",
                icon: <Settings className="size-4 flex-none" />
            }
        ]
    }
];

export const adminNavSections = (env?: Env): SidebarNavSection[] => [
    {
        heading: "sidebarAdmin",
        items: [
            {
                title: "sidebarAllUsers",
                href: "/admin/users",
                icon: <Users className="size-4 flex-none" />
            },
            {
                title: "sidebarOrgs",
                href: "/admin/organizations",
                icon: <Building2Icon className="size-4 flex-none" />
            },
            {
                title: "sidebarApiKeys",
                href: "/admin/api-keys",
                icon: <KeyRound className="size-4 flex-none" />
            },
            ...(build === "oss" ||
            env?.app.identityProviderMode === "global" ||
            env?.app.identityProviderMode === undefined
                ? [
                      {
                          title: "sidebarIdentityProviders",
                          href: "/admin/idp",
                          icon: <Fingerprint className="size-4 flex-none" />
                      }
                  ]
                : []),
            ...(build === "enterprise"
                ? [
                      {
                          title: "sidebarLicense",
                          href: "/admin/license",
                          icon: <TicketCheck className="size-4 flex-none" />
                      }
                  ]
                : [])
        ]
    }
];

export type CommandBarNavSection = {
    // Added from 'dev' branch
    heading: string;
    items: CommandBarNavItem[];
};

export type CommandBarNavItem = {
    href?: string;
    title: string;
    icon?: React.ReactNode;
    showEE?: boolean;
    isBeta?: boolean;
};

export const commandBarNavSections = (
    env?: Env,
    options?: OrgNavSectionsOptions
): CommandBarNavSection[] => [
    {
        heading: "commandLauncher",
        items: [
            {
                title: "commandResourceLauncher",
                href: "/{orgId}",
                icon: <LayoutGrid className="size-4 flex-none" />
            }
        ]
    },
    {
        heading: "network",
        items: [
            {
                title: "commandSites",
                href: "/{orgId}/settings/sites",
                icon: <Plug className="size-4 flex-none" />
            },
            ...(!env?.flags.disableEnterpriseFeatures
                ? [
                      {
                          title: "commandProvisioning",
                          href: "/{orgId}/settings/provisioning",
                          icon: <Boxes className="size-4 flex-none" />
                      }
                  ]
                : []),
            {
                title: "commandProxyResources",
                href: "/{orgId}/settings/resources/public",
                icon: <AppWindow className="size-4 flex-none" />
            },
            {
                title: "commandClientResources",
                href: "/{orgId}/settings/resources/private",
                icon: <Network className="size-4 flex-none" />
            },
            ...(!env?.flags.disableEnterpriseFeatures
                ? [
                      {
                          title: "commandResourceSessions",
                          href: "/{orgId}/settings/access/resource-sessions",
                          icon: <Cookie className="size-4 flex-none" />
                      }
                  ]
                : []),
            {
                title: "commandShareableLinks",
                href: "/{orgId}/settings/share-links",
                icon: <LinkIcon className="size-4 flex-none" />
            },
            ...(!env?.flags.disableEnterpriseFeatures
                ? [
                      {
                          title: "commandResourcePolicies",
                          href: "/{orgId}/settings/policies/resources/public",
                          icon: <ShieldIcon className="size-4 flex-none" />
                      }
                  ]
                : []),
            {
                href: "/{orgId}/settings/clients/user",
                title: "commandUserDevices",
                icon: <Laptop className="size-4 flex-none" />
            },
            {
                href: "/{orgId}/settings/clients/machine",
                title: "commandMachineClients",
                icon: <Server className="size-4 flex-none" />
            },
            {
                title: "sidebarRedirects",
                href: "/{orgId}/settings/redirects",
                icon: <Repeat className="size-4 flex-none" />
            },
            ...(!env?.flags.disableEnterpriseFeatures
                ? [
                      {
                          title: "commandDnsBlocking",
                          href: "/{orgId}/settings/dns-lists",
                          icon: <ShieldBan className="size-4 flex-none" />
                      }
                  ]
                : []),
            ...(env?.flags.usePangolinDns
                ? [
                      {
                          title: "commandRemoteExitNodes",
                          href: "/{orgId}/settings/remote-exit-nodes",
                          icon: <Server className="size-4 flex-none" />
                      }
                  ]
                : [])
        ]
    },
    {
        heading: "sidebarTeam",
        items: [
            {
                title: "commandUsers",
                href: "/{orgId}/settings/access/users",
                icon: <User className="size-4 flex-none" />
            },
            {
                title: "commandInvitations",
                href: "/{orgId}/settings/access/invitations",
                icon: <TicketCheck className="size-4 flex-none" />
            },
            {
                title: "commandRoles",
                href: "/{orgId}/settings/access/roles",
                icon: <Users className="size-4 flex-none" />
            },
            ...(!env?.flags.disableEnterpriseFeatures
                ? [
                      {
                          title: "commandApprovals",
                          href: "/{orgId}/settings/access/approvals",
                          icon: <UserCog className="size-4 flex-none" />
                      }
                  ]
                : []),
            // PaidFeaturesAlert
            ...((build === "oss" && !env?.flags.disableEnterpriseFeatures) ||
            build === "saas" ||
            env?.app.identityProviderMode === "org" ||
            (env?.app.identityProviderMode === undefined && build !== "oss")
                ? [
                      {
                          title: "commandIdentityProviders",
                          href: "/{orgId}/settings/idp",
                          icon: <Fingerprint className="size-4 flex-none" />
                      }
                  ]
                : [])
        ]
    },
    {
        heading: "sidebarAiGateway",
        items: [
            {
                title: "commandAiProviders",
                href: "/{orgId}/settings/ai-providers",
                icon: <Sparkles className="size-4 flex-none" />
            },
            {
                title: "commandVirtualApiKeys",
                href: "/{orgId}/settings/virtual-api-keys",
                icon: <KeyRound className="size-4 flex-none" />
            },
            ...(!env?.flags.disableEnterpriseFeatures
                ? [
                      {
                          title: "commandAiAppLists",
                          href: "/{orgId}/settings/ai-app-lists",
                          icon: <BotOff className="size-4 flex-none" />
                      }
                  ]
                : [])
        ]
    },
    {
        heading: "sidebarAnalytics",
        items: [
            {
                title: "commandLogsAnalytics",
                href: "/{orgId}/settings/logs/analytics",
                icon: <ChartLine className="size-4 flex-none" />
            },
            {
                title: "commandLogsAiUsage",
                href: "/{orgId}/settings/logs/ai-usage",
                icon: <Coins className="size-4 flex-none" />
            },
            ...(!env?.flags.disableEnterpriseFeatures
                ? [
                      {
                          title: "commandDnsAnalytics",
                          href: "/{orgId}/settings/logs/dns-analytics",
                          icon: <ShieldBan className="size-4 flex-none" />
                      }
                  ]
                : [])
        ]
    },
    {
        heading: "sidebarLogs",
        items: [
            {
                title: "commandLogsRequest",
                href: "/{orgId}/settings/logs/request",
                icon: <SquareMousePointer className="size-4 flex-none" />
            },
            {
                title: "commandLogsAi",
                href: "/{orgId}/settings/logs/ai",
                icon: <Bot className="size-4 flex-none" />
            },
            ...(!env?.flags.disableEnterpriseFeatures
                ? [
                      {
                          title: "commandLogsAccess",
                          href: "/{orgId}/settings/logs/access",
                          icon: <ScanEye className="size-4 flex-none" />
                      },
                      {
                          title: "commandLogsAction",
                          href: "/{orgId}/settings/logs/action",
                          icon: <Logs className="size-4 flex-none" />
                      },
                      {
                          title: "commandLogsConnection",
                          href: "/{orgId}/settings/logs/connection",
                          icon: <Cable className="size-4 flex-none" />
                      },
                      {
                          title: "commandLogsSsh",
                          href: "/{orgId}/settings/logs/ssh",
                          icon: <SquareTerminal className="size-4 flex-none" />
                      },
                      {
                          title: "commandLogsDns",
                          href: "/{orgId}/settings/logs/dns",
                          icon: <Radar className="size-4 flex-none" />
                      },
                      {
                          title: "commandLogsAiGovernance",
                          href: "/{orgId}/settings/logs/ai-governance",
                          icon: <BotOff className="size-4 flex-none" />
                      },
                      {
                          title: "commandLogsStreaming",
                          href: "/{orgId}/settings/logs/streaming",
                          icon: <Unplug className="size-4 flex-none" />
                      }
                  ]
                : [])
        ]
    },
    {
        heading: "commandManagement",
        items: [
            ...(!env?.flags.disableEnterpriseFeatures
                ? [
                      {
                          title: "commandAlerting",
                          href: "/{orgId}/settings/alerting",
                          icon: <BellRing className="size-4 flex-none" />
                      }
                  ]
                : []),
            {
                title: "commandBluePrints",
                href: "/{orgId}/settings/blueprints",
                icon: <ReceiptText className="size-4 flex-none" />
            },
            {
                title: "commandApiKeys",
                href: "/{orgId}/settings/api-keys",
                icon: <KeyRound className="size-4 flex-none" />
            },
            ...(!env?.flags.disableEnterpriseFeatures
                ? [
                      {
                          title: "labels",
                          href: "/{orgId}/settings/labels",
                          icon: <TagIcon className="size-4 flex-none" />
                      }
                  ]
                : [])
        ]
    },

    {
        heading: "commandOrganization",
        items: [
            {
                title: "commandSettings",
                href: "/{orgId}/settings/general",
                icon: <Settings className="size-4 flex-none" />
            },
            {
                title: "commandDomains",
                href: "/{orgId}/settings/domains",
                icon: <Globe className="size-4 flex-none" />
            }
        ]
    },
    ...(build === "saas" && options?.isPrimaryOrg
        ? [
              {
                  heading: "commandBillingAndLicenses",
                  items: [
                      {
                          title: "commandBilling",
                          href: "/{orgId}/settings/billing",
                          icon: <CreditCard className="size-4 flex-none" />
                      },
                      {
                          title: "commandEnterpriseLicenses",
                          href: "/{orgId}/settings/license",
                          icon: <TicketCheck className="size-4 flex-none" />
                      }
                  ]
              }
          ]
        : [])
];
