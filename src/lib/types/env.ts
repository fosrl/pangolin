export type Env = {
    app: {
        environment: string;
        sandbox_mode: boolean;
        version: string;
        dashboardUrl: string;
        notifications: {
            product_updates: boolean;
            new_releases: boolean;
        };
        identityProviderMode?: "global" | "org";
    };
    server: {
        externalPort: string;
        nextPort: string;
        sessionCookieName: string;
        resourceAccessTokenParam: string;
        resourceSessionRequestParam: string;
        resourceAccessTokenHeadersId: string;
        resourceAccessTokenHeadersToken: string;
        reoClientId?: string;
        maxmind_db_path?: string;
        maxmind_asn_path?: string;
        /** dns_blocklists.max_list_domains: most domains in one DNS list */
        dnsListMaxDomains: number;
    };
    email: {
        emailEnabled: boolean;
    };
    flags: {
        disableSignupWithoutInvite: boolean;
        disableUserCreateOrg: boolean;
        emailVerificationRequired: boolean;
        allowRawResources: boolean;
        disableLocalSites: boolean;
        disableBasicWireguardSites: boolean;
        hideSupporterKey: boolean;
        usePangolinDns: boolean;
        disableProductHelpBanners: boolean;
        disableEnterpriseFeatures: boolean;
        disableVirtualApiKeysUi: boolean;
        enableApiCreateUserSessions: boolean;
        disableLoginOrgNames: boolean;
        aiAssistantEnabled: boolean;
        /** mcp.enabled: AI agents can connect (Connected agents in profile) */
        mcpEnabled: boolean;
        /** ai_agent.approvals: who decides whether changes need approval */
        aiAssistantApprovals: "always" | "user_choice" | "never";
        /** ai_agent.suggestions: suggested questions in an empty chat */
        aiAssistantSuggestions: boolean;
        /** ai_agent.read_only: the assistant can only look, for everyone */
        aiAssistantReadOnly: boolean;
    };
    branding: {
        appName?: string;
        background_image_path?: string;
        hideAuthLayoutFooter?: boolean;
        hidePoweredBy?: boolean;
        logo?: {
            lightPath?: string;
            darkPath?: string;
            authPage?: {
                width?: number;
                height?: number;
            };
            navbar?: {
                width?: number;
                height?: number;
            };
        };
        loginPage: {
            subtitleText?: string;
        };
        signupPage: {
            subtitleText?: string;
        };
        resourceAuthPage: {
            showLogo?: boolean;
            hidePoweredBy?: boolean;
            titleText?: string;
            subtitleText?: string;
        };
        footer?: string;
    };
};
