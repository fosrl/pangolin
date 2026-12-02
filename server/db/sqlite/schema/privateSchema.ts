import { InferSelectModel } from "drizzle-orm";
import {
    index,
    integer,
    primaryKey,
    real,
    sqliteTable,
    text,
    uniqueIndex
} from "drizzle-orm/sqlite-core";
import {
    aiProviders,
    clients,
    domains,
    exitNodes,
    labels,
    orgs,
    resources,
    roles,
    sessions,
    siteResources,
    sites,
    targetHealthCheck,
    users,
    virtualApiKeys
} from "./schema";

export const dnsChallenge = sqliteTable("dnsChallenges", {
    dnsChallengeId: integer("dnsChallengeId").primaryKey({
        autoIncrement: true
    }),
    domain: text("domain").notNull(),
    token: text("token").notNull(),
    keyAuthorization: text("keyAuthorization").notNull(),
    createdAt: integer("createdAt").notNull(),
    expiresAt: integer("expiresAt").notNull(),
    completed: integer("completed", { mode: "boolean" }).default(false)
});

// User-defined records served by the authoritative DNS server for a domain
// delegated to Pangolin (type "ns"). fullDomain is the lowercase FQDN without
// a trailing dot, precomputed so the DNS server can look records up directly.
export const customDnsRecords = sqliteTable(
    "customDnsRecords",
    {
        customDnsRecordId: integer("customDnsRecordId").primaryKey({
            autoIncrement: true
        }),
        domainId: text("domainId")
            .notNull()
            .references(() => domains.domainId, { onDelete: "cascade" }),
        name: text("name").notNull(), // relative to the domain, "@" for the apex
        fullDomain: text("fullDomain").notNull(),
        type: text("type")
            .$type<"A" | "AAAA" | "CNAME" | "MX" | "NS" | "SRV" | "TXT">()
            .notNull(),
        values: text("values").notNull(), // JSON array of strings, one resource record each
        ttl: integer("ttl").notNull().default(300),
        priority: integer("priority"), // MX and SRV
        weight: integer("weight"), // SRV
        port: integer("port"), // SRV
        enabled: integer("enabled", { mode: "boolean" })
            .notNull()
            .default(true),
        createdAt: integer("createdAt").notNull(),
        updatedAt: integer("updatedAt").notNull()
    },
    (t) => [
        index("idx_customDnsRecords_fullDomain").on(t.fullDomain),
        index("idx_customDnsRecords_domainId").on(t.domainId)
    ]
);

export const account = sqliteTable("account", {
    accountId: integer("accountId").primaryKey({ autoIncrement: true }),
    userId: text("userId")
        .notNull()
        .references(() => users.userId, { onDelete: "cascade" })
});

export const customers = sqliteTable("customers", {
    customerId: text("customerId").primaryKey().notNull(),
    orgId: text("orgId")
        .notNull()
        .references(() => orgs.orgId, { onDelete: "cascade" }),
    // accountId: integer("accountId")
    //     .references(() => account.accountId, { onDelete: "cascade" }), // Optional, if using accounts
    email: text("email"),
    name: text("name"),
    phone: text("phone"),
    address: text("address"),
    createdAt: integer("createdAt").notNull(),
    updatedAt: integer("updatedAt").notNull()
});

export const subscriptions = sqliteTable("subscriptions", {
    subscriptionId: text("subscriptionId").primaryKey().notNull(),
    customerId: text("customerId")
        .notNull()
        .references(() => customers.customerId, { onDelete: "cascade" }),
    status: text("status").notNull().default("active"), // active, past_due, canceled, unpaid
    canceledAt: integer("canceledAt"),
    createdAt: integer("createdAt").notNull(),
    updatedAt: integer("updatedAt"),
    version: integer("version"),
    expiresAt: integer("expiresAt"),
    trial: integer("trial", { mode: "boolean" }).default(false),
    billingCycleAnchor: integer("billingCycleAnchor"),
    type: text("type"), // tier1, tier2, tier3, or license
    override: integer("override", { mode: "boolean" }).default(false)
});

export const subscriptionItems = sqliteTable("subscriptionItems", {
    subscriptionItemId: integer("subscriptionItemId").primaryKey({
        autoIncrement: true
    }),
    stripeSubscriptionItemId: text("stripeSubscriptionItemId"),
    subscriptionId: text("subscriptionId")
        .notNull()
        .references(() => subscriptions.subscriptionId, {
            onDelete: "cascade"
        }),
    planId: text("planId").notNull(),
    priceId: text("priceId"),
    featureId: text("featureId"),
    meterId: text("meterId"),
    unitAmount: real("unitAmount"),
    tiers: text("tiers"),
    interval: text("interval"),
    currentPeriodStart: integer("currentPeriodStart"),
    currentPeriodEnd: integer("currentPeriodEnd"),
    name: text("name")
});

export const accountDomains = sqliteTable("accountDomains", {
    accountId: integer("accountId")
        .notNull()
        .references(() => account.accountId, { onDelete: "cascade" }),
    domainId: text("domainId")
        .notNull()
        .references(() => domains.domainId, { onDelete: "cascade" })
});

export const usage = sqliteTable("usage", {
    usageId: text("usageId").primaryKey(),
    featureId: text("featureId").notNull(),
    orgId: text("orgId")
        .references(() => orgs.orgId, { onDelete: "cascade" })
        .notNull(),
    meterId: text("meterId"),
    instantaneousValue: real("instantaneousValue"),
    latestValue: real("latestValue").notNull(),
    previousValue: real("previousValue"),
    updatedAt: integer("updatedAt").notNull(),
    rolledOverAt: integer("rolledOverAt"),
    nextRolloverAt: integer("nextRolloverAt")
});

export const limits = sqliteTable("limits", {
    limitId: text("limitId").primaryKey(),
    featureId: text("featureId").notNull(),
    orgId: text("orgId")
        .references(() => orgs.orgId, {
            onDelete: "cascade"
        })
        .notNull(),
    value: real("value"),
    override: integer("override", { mode: "boolean" }).default(false),
    description: text("description")
});

export const usageNotifications = sqliteTable("usageNotifications", {
    notificationId: integer("notificationId").primaryKey({
        autoIncrement: true
    }),
    orgId: text("orgId")
        .notNull()
        .references(() => orgs.orgId, { onDelete: "cascade" }),
    featureId: text("featureId").notNull(),
    limitId: text("limitId").notNull(),
    notificationType: text("notificationType").notNull(),
    sentAt: integer("sentAt").notNull()
});

export const domainNamespaces = sqliteTable("domainNamespaces", {
    domainNamespaceId: text("domainNamespaceId").primaryKey(),
    domainId: text("domainId")
        .references(() => domains.domainId, {
            onDelete: "set null"
        })
        .notNull()
});

export const exitNodeOrgs = sqliteTable("exitNodeOrgs", {
    exitNodeId: integer("exitNodeId")
        .notNull()
        .references(() => exitNodes.exitNodeId, { onDelete: "cascade" }),
    orgId: text("orgId")
        .notNull()
        .references(() => orgs.orgId, { onDelete: "cascade" })
});

export const remoteExitNodes = sqliteTable("remoteExitNode", {
    remoteExitNodeId: text("id").primaryKey(),
    secretHash: text("secretHash").notNull(),
    dateCreated: text("dateCreated").notNull(),
    version: text("version"),
    secondaryVersion: text("secondaryVersion"), // This is to detect the new nodes after the transition to pangolin-node
    exitNodeId: integer("exitNodeId").references(() => exitNodes.exitNodeId, {
        onDelete: "cascade"
    })
});

export const remoteExitNodeResources = sqliteTable("remoteExitNodeResources", {
    remoteExitNodeResourceId: integer("remoteExitNodeResourceId").primaryKey({
        autoIncrement: true
    }),
    remoteExitNodeId: text("remoteExitNodeId")
        .notNull()
        .references(() => remoteExitNodes.remoteExitNodeId, {
            onDelete: "cascade"
        }),
    destination: text("destination").notNull() // a cidr range
});

export const remoteExitNodePreferenceLabels = sqliteTable(
    // this controls what sites are enforced to connect to this node
    "remoteExitNodePreferenceLabels",
    {
        remoteExitNodePreferenceLabelId: integer(
            "remoteExitNodePreferenceLabelId"
        ).primaryKey({ autoIncrement: true }),
        remoteExitNodeId: text("remoteExitNodeId")
            .references(() => remoteExitNodes.remoteExitNodeId, {
                onDelete: "cascade"
            })
            .notNull(),
        labelId: integer("labelId")
            .references(() => labels.labelId, {
                onDelete: "cascade"
            })
            .notNull()
    },
    (t) => [
        uniqueIndex("remote_exit_node_preference_label_uniq").on(
            t.remoteExitNodeId,
            t.labelId
        )
    ]
);

export const remoteExitNodeSessions = sqliteTable("remoteExitNodeSession", {
    sessionId: text("id").primaryKey(),
    remoteExitNodeId: text("remoteExitNodeId")
        .notNull()
        .references(() => remoteExitNodes.remoteExitNodeId, {
            onDelete: "cascade"
        }),
    expiresAt: integer("expiresAt").notNull()
});

export const loginPage = sqliteTable("loginPage", {
    loginPageId: integer("loginPageId").primaryKey({ autoIncrement: true }),
    subdomain: text("subdomain"),
    fullDomain: text("fullDomain"),
    exitNodeId: integer("exitNodeId").references(() => exitNodes.exitNodeId, {
        onDelete: "set null"
    }),
    domainId: text("domainId").references(() => domains.domainId, {
        onDelete: "set null"
    })
});

export const loginPageOrg = sqliteTable("loginPageOrg", {
    loginPageId: integer("loginPageId")
        .notNull()
        .references(() => loginPage.loginPageId, { onDelete: "cascade" }),
    orgId: text("orgId")
        .notNull()
        .references(() => orgs.orgId, { onDelete: "cascade" })
});

export const loginPageBranding = sqliteTable("loginPageBranding", {
    loginPageBrandingId: integer("loginPageBrandingId").primaryKey({
        autoIncrement: true
    }),
    logoUrl: text("logoUrl"),
    logoWidth: integer("logoWidth").notNull(),
    logoHeight: integer("logoHeight").notNull(),
    primaryColor: text("primaryColor"),
    resourceTitle: text("resourceTitle").notNull(),
    resourceSubtitle: text("resourceSubtitle"),
    orgTitle: text("orgTitle"),
    orgSubtitle: text("orgSubtitle"),
    customCss: text("customCss")
});

export const loginPageBrandingOrg = sqliteTable("loginPageBrandingOrg", {
    loginPageBrandingId: integer("loginPageBrandingId")
        .notNull()
        .references(() => loginPageBranding.loginPageBrandingId, {
            onDelete: "cascade"
        }),
    orgId: text("orgId")
        .notNull()
        .references(() => orgs.orgId, { onDelete: "cascade" })
});

export const sessionTransferToken = sqliteTable("sessionTransferToken", {
    token: text("token").primaryKey(),
    sessionId: text("sessionId")
        .notNull()
        .references(() => sessions.sessionId, {
            onDelete: "cascade"
        }),
    encryptedSession: text("encryptedSession").notNull(),
    expiresAt: integer("expiresAt").notNull()
});

export const actionAuditLog = sqliteTable(
    "actionAuditLog",
    {
        id: integer("id").primaryKey({ autoIncrement: true }),
        timestamp: integer("timestamp").notNull(), // this is EPOCH time in seconds
        orgId: text("orgId")
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        actorType: text("actorType").notNull(),
        actor: text("actor").notNull(),
        actorId: text("actorId").notNull(),
        action: text("action").notNull(),
        metadata: text("metadata")
    },
    (table) => [
        index("idx_actionAuditLog_timestamp").on(table.timestamp),
        index("idx_actionAuditLog_org_timestamp").on(
            table.orgId,
            table.timestamp
        )
    ]
);

export const accessAuditLog = sqliteTable(
    "accessAuditLog",
    {
        id: integer("id").primaryKey({ autoIncrement: true }),
        timestamp: integer("timestamp").notNull(), // this is EPOCH time in seconds
        orgId: text("orgId")
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        actorType: text("actorType"),
        actor: text("actor"),
        actorId: text("actorId"),
        resourceId: integer("resourceId"),
        siteResourceId: integer("siteResourceId"),
        ip: text("ip"),
        location: text("location"),
        type: text("type").notNull(),
        action: integer("action", { mode: "boolean" }).notNull(),
        userAgent: text("userAgent"),
        metadata: text("metadata")
    },
    (table) => [
        index("idx_identityAuditLog_timestamp").on(table.timestamp),
        index("idx_identityAuditLog_org_timestamp").on(
            table.orgId,
            table.timestamp
        )
    ]
);

export const connectionAuditLog = sqliteTable(
    "connectionAuditLog",
    {
        id: integer("id").primaryKey({ autoIncrement: true }),
        sessionId: text("sessionId").notNull(),
        siteResourceId: integer("siteResourceId").references(
            () => siteResources.siteResourceId,
            { onDelete: "cascade" }
        ),
        orgId: text("orgId").references(() => orgs.orgId, {
            onDelete: "cascade"
        }),
        siteId: integer("siteId").references(() => sites.siteId, {
            onDelete: "cascade"
        }),
        clientId: integer("clientId").references(() => clients.clientId, {
            onDelete: "cascade"
        }),
        clientEndpoint: text("clientEndpoint"),
        userId: text("userId").references(() => users.userId, {
            onDelete: "cascade"
        }),
        sourceAddr: text("sourceAddr").notNull(),
        destAddr: text("destAddr").notNull(),
        protocol: text("protocol").notNull(),
        startedAt: integer("startedAt").notNull(),
        endedAt: integer("endedAt"),
        bytesTx: integer("bytesTx"),
        bytesRx: integer("bytesRx")
    },
    (table) => [
        index("idx_accessAuditLog_startedAt").on(table.startedAt),
        index("idx_accessAuditLog_org_startedAt").on(
            table.orgId,
            table.startedAt
        ),
        index("idx_accessAuditLog_siteResourceId").on(table.siteResourceId)
    ]
);

export const approvals = sqliteTable("approvals", {
    approvalId: integer("approvalId").primaryKey({ autoIncrement: true }),
    timestamp: integer("timestamp").notNull(), // this is EPOCH time in seconds
    orgId: text("orgId")
        .references(() => orgs.orgId, {
            onDelete: "cascade"
        })
        .notNull(),
    clientId: integer("clientId").references(() => clients.clientId, {
        onDelete: "cascade"
    }), // olms reference user devices clients
    userId: text("userId").references(() => users.userId, {
        // optionally tied to a user and in this case delete when the user deletes
        onDelete: "cascade"
    }),
    decision: text("decision")
        .$type<"approved" | "denied" | "pending">()
        .default("pending")
        .notNull(),
    type: text("type")
        .$type<"user_device" | "ai_app" /*| 'proxy' // for later */>()
        .notNull(),
    // Catalog id of the AI app (server/lib/aiApps/catalog.ts) for "ai_app"
    // approvals, which are per user and app rather than per device.
    aiAppId: text("aiAppId")
});

export const bannedEmails = sqliteTable("bannedEmails", {
    email: text("email").primaryKey()
});

export const bannedIps = sqliteTable("bannedIps", {
    ip: text("ip").primaryKey()
});

export const siteProvisioningKeys = sqliteTable("siteProvisioningKeys", {
    siteProvisioningKeyId: text("siteProvisioningKeyId").primaryKey(),
    name: text("name").notNull(),
    siteProvisioningKeyHash: text("siteProvisioningKeyHash").notNull(),
    lastChars: text("lastChars").notNull(),
    createdAt: text("dateCreated").notNull(),
    lastUsed: text("lastUsed"),
    maxBatchSize: integer("maxBatchSize"), // null = no limit
    numUsed: integer("numUsed").notNull().default(0),
    validUntil: text("validUntil"),
    approveNewSites: integer("approveNewSites", { mode: "boolean" })
        .notNull()
        .default(true)
});

export const siteProvisioningKeyOrg = sqliteTable(
    "siteProvisioningKeyOrg",
    {
        siteProvisioningKeyId: text("siteProvisioningKeyId")
            .notNull()
            .references(() => siteProvisioningKeys.siteProvisioningKeyId, {
                onDelete: "cascade"
            }),
        orgId: text("orgId")
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" })
    },
    (table) => [
        primaryKey({
            columns: [table.siteProvisioningKeyId, table.orgId]
        })
    ]
);

export const eventStreamingDestinations = sqliteTable(
    "eventStreamingDestinations",
    {
        destinationId: integer("destinationId").primaryKey({
            autoIncrement: true
        }),
        orgId: text("orgId")
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        sendConnectionLogs: integer("sendConnectionLogs", { mode: "boolean" })
            .notNull()
            .default(false),
        sendRequestLogs: integer("sendRequestLogs", { mode: "boolean" })
            .notNull()
            .default(false),
        sendActionLogs: integer("sendActionLogs", { mode: "boolean" })
            .notNull()
            .default(false),
        sendAccessLogs: integer("sendAccessLogs", { mode: "boolean" })
            .notNull()
            .default(false),
        sendAISessionLogs: integer("sendAISessionLogs", { mode: "boolean" })
            .notNull()
            .default(false),
        sendDnsLogs: integer("sendDnsLogs", { mode: "boolean" })
            .notNull()
            .default(false),
        sendSshLogs: integer("sendSshLogs", { mode: "boolean" }) // SSH sessions and commands
            .notNull()
            .default(false),
        type: text("type").notNull(), // e.g. "http", "kafka", etc.
        config: text("config").notNull(), // JSON string with the configuration for the destination
        enabled: integer("enabled", { mode: "boolean" })
            .notNull()
            .default(true),
        lastError: text("lastError"), // last send error message, null if healthy
        lastErrorAt: integer("lastErrorAt"), // epoch ms of last error, null if healthy
        createdAt: integer("createdAt").notNull(),
        updatedAt: integer("updatedAt").notNull()
    }
);

export const eventStreamingCursors = sqliteTable(
    "eventStreamingCursors",
    {
        cursorId: integer("cursorId").primaryKey({ autoIncrement: true }),
        destinationId: integer("destinationId")
            .notNull()
            .references(() => eventStreamingDestinations.destinationId, {
                onDelete: "cascade"
            }),
        logType: text("logType").notNull(), // a LogType from server/private/lib/logStreaming/types.ts
        lastSentId: integer("lastSentId").notNull().default(0),
        lastSentAt: integer("lastSentAt"), // epoch milliseconds, null if never sent
        // Second cursor component for log types not streamed in id order
        // (sshSession: endedLoggedAt of the last sent row), null otherwise
        lastSentTimestamp: integer("lastSentTimestamp")
    },
    (table) => [
        uniqueIndex("idx_eventStreamingCursors_dest_type").on(
            table.destinationId,
            table.logType
        )
    ]
);

export const alertRules = sqliteTable("alertRules", {
    alertRuleId: integer("alertRuleId").primaryKey({ autoIncrement: true }),
    orgId: text("orgId")
        .notNull()
        .references(() => orgs.orgId, { onDelete: "cascade" }),
    name: text("name").notNull(),
    eventType: text("eventType")
        .$type<
            | "site_online"
            | "site_offline"
            | "site_toggle"
            | "health_check_healthy"
            | "health_check_unhealthy"
            | "health_check_toggle"
            | "resource_healthy"
            | "resource_unhealthy"
            | "resource_degraded"
            | "resource_toggle"
        >()
        .notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    cooldownSeconds: integer("cooldownSeconds").notNull().default(300),
    allSites: integer("allSites", { mode: "boolean" }).notNull().default(false),
    allHealthChecks: integer("allHealthChecks", { mode: "boolean" })
        .notNull()
        .default(false),
    allResources: integer("allResources", { mode: "boolean" })
        .notNull()
        .default(false),
    lastTriggeredAt: integer("lastTriggeredAt"),
    createdAt: integer("createdAt").notNull(),
    updatedAt: integer("updatedAt").notNull()
});

export const alertSites = sqliteTable("alertSites", {
    alertRuleId: integer("alertRuleId")
        .notNull()
        .references(() => alertRules.alertRuleId, { onDelete: "cascade" }),
    siteId: integer("siteId")
        .notNull()
        .references(() => sites.siteId, { onDelete: "cascade" })
});

export const alertHealthChecks = sqliteTable("alertHealthChecks", {
    alertRuleId: integer("alertRuleId")
        .notNull()
        .references(() => alertRules.alertRuleId, { onDelete: "cascade" }),
    healthCheckId: integer("healthCheckId")
        .notNull()
        .references(() => targetHealthCheck.targetHealthCheckId, {
            onDelete: "cascade"
        })
});

export const alertResources = sqliteTable("alertResources", {
    alertRuleId: integer("alertRuleId")
        .notNull()
        .references(() => alertRules.alertRuleId, { onDelete: "cascade" }),
    resourceId: integer("resourceId")
        .notNull()
        .references(() => resources.resourceId, { onDelete: "cascade" })
});

// Rules match any source (site / resource / health check) carrying at least
// one of these labels, in addition to the explicit junction tables above.
export const alertLabels = sqliteTable("alertLabels", {
    alertRuleId: integer("alertRuleId")
        .notNull()
        .references(() => alertRules.alertRuleId, { onDelete: "cascade" }),
    labelId: integer("labelId")
        .notNull()
        .references(() => labels.labelId, { onDelete: "cascade" })
});

export const alertEmailActions = sqliteTable("alertEmailActions", {
    emailActionId: integer("emailActionId").primaryKey({ autoIncrement: true }),
    alertRuleId: integer("alertRuleId")
        .notNull()
        .references(() => alertRules.alertRuleId, { onDelete: "cascade" }),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    lastSentAt: integer("lastSentAt")
});

export const alertEmailRecipients = sqliteTable("alertEmailRecipients", {
    recipientId: integer("recipientId").primaryKey({ autoIncrement: true }),
    emailActionId: integer("emailActionId")
        .notNull()
        .references(() => alertEmailActions.emailActionId, {
            onDelete: "cascade"
        }),
    userId: text("userId").references(() => users.userId, {
        onDelete: "cascade"
    }),
    roleId: integer("roleId").references(() => roles.roleId, {
        onDelete: "cascade"
    }),
    email: text("email")
});

export const alertWebhookActions = sqliteTable("alertWebhookActions", {
    webhookActionId: integer("webhookActionId").primaryKey({
        autoIncrement: true
    }),
    alertRuleId: integer("alertRuleId")
        .notNull()
        .references(() => alertRules.alertRuleId, { onDelete: "cascade" }),
    webhookUrl: text("webhookUrl").notNull(),
    config: text("config"), // encrypted JSON with auth config (authType, credentials)
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    lastSentAt: integer("lastSentAt")
});

export const roleClientSettings = sqliteTable("roleClientSettings", {
    roleId: integer("roleId")
        .primaryKey()
        .references(() => roles.roleId, { onDelete: "cascade" }),
    orgId: text("orgId")
        .notNull()
        .references(() => orgs.orgId, { onDelete: "cascade" }),
    // Off means clients get nothing from this role, even if values are saved below
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    // For every setting below, null means the server doesn't manage it
    overrideDns: integer("overrideDns", { mode: "boolean" }),
    mtu: integer("mtu"),
    tunnelDns: integer("tunnelDns", { mode: "boolean" }),
    primaryDns: text("primaryDns"),
    secondaryDns: text("secondaryDns"),
    exitNodeTakesPrecedence: integer("exitNodeTakesPrecedence", {
        mode: "boolean"
    }),
    exitNodeSiteResourceId: integer("exitNodeSiteResourceId").references(
        () => siteResources.siteResourceId,
        { onDelete: "set null" }
    ),
    // false: the exit node is a default the user can change; true: it is forced
    exitNodeLocked: integer("exitNodeLocked", { mode: "boolean" })
        .notNull()
        .default(false),
    matchDomains: text("matchDomains"), // JSON array of FQDN wildcard patterns
    preferLocalRoutes: integer("preferLocalRoutes", { mode: "boolean" })
});

// DNS blocking. Custom lists are a newline separated set of domains an org
// defines itself; roles pick lists plus built-in categories.
export const dnsBlockLists = sqliteTable(
    "dnsBlockLists",
    {
        dnsBlockListId: integer("dnsBlockListId").primaryKey({
            autoIncrement: true
        }),
        orgId: text("orgId")
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        name: text("name").notNull(),
        description: text("description"),
        domains: text("domains").notNull().default(""), // newline separated
        domainCount: integer("domainCount").notNull().default(0),
        // Send browsers to the org's block page instead of failing the lookup
        showBlockPage: integer("showBlockPage", { mode: "boolean" })
            .notNull()
            .default(false),
        // "block" or "allow", fixed when the list is created. An allow list
        // overrides every block list on the same device.
        listType: text("listType").notNull().default("block"),
        // Set for lists fetched from a URL; their domains are replaced on
        // every refresh and can't be edited.
        sourceUrl: text("sourceUrl"),
        lastFetchedAt: integer("lastFetchedAt"), // epoch seconds
        lastFetchError: text("lastFetchError"),
        etag: text("etag"),
        skippedLines: integer("skippedLines").notNull().default(0),
        updatedAt: integer("updatedAt").notNull() // epoch seconds
    },
    (table) => [index("idx_dnsBlockLists_orgId").on(table.orgId)]
);

// Wording of the page users see when they open a blocked site. No row means the
// defaults. Text may contain {{domain}} and {{orgName}} placeholders.
export const dnsBlockPageSettings = sqliteTable("dnsBlockPageSettings", {
    orgId: text("orgId")
        .primaryKey()
        .references(() => orgs.orgId, { onDelete: "cascade" }),
    title: text("title"),
    message: text("message"),
    contact: text("contact")
});

export const roleDnsBlockLists = sqliteTable(
    "roleDnsBlockLists",
    {
        roleId: integer("roleId")
            .notNull()
            .references(() => roles.roleId, { onDelete: "cascade" }),
        dnsBlockListId: integer("dnsBlockListId")
            .notNull()
            .references(() => dnsBlockLists.dnsBlockListId, {
                onDelete: "cascade"
            })
    },
    (table) => [
        primaryKey({ columns: [table.roleId, table.dnsBlockListId] }),
        index("idx_roleDnsBlockLists_list").on(table.dnsBlockListId)
    ]
);

// DNS queries (allowed and blocked) reported by olm, aggregated per client,
// domain, action and reporting batch. clientId and userId are not foreign keys
// because this table can live in a separate logs database.
export const dnsQueryLog = sqliteTable(
    "dnsQueryLog",
    {
        id: integer("id").primaryKey({ autoIncrement: true }),
        orgId: text("orgId")
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        clientId: integer("clientId"),
        userId: text("userId"),
        domain: text("domain").notNull(),
        action: text("action").notNull(), // "allowed" | "blocked"
        count: integer("count").notNull(),
        timestamp: integer("timestamp").notNull() // epoch seconds, when the domain was first queried in the batch
    },
    (table) => [
        index("idx_dnsQueryLog_timestamp").on(table.timestamp),
        index("idx_dnsQueryLog_org_timestamp").on(table.orgId, table.timestamp),
        index("idx_dnsQueryLog_org_domain").on(table.orgId, table.domain)
    ]
);

// The lists (built-in categories and the org's custom lists) each logged query
// matched, so the log can be filtered and summarized by list. listKey is
// "cat:<category>" or "custom:<dnsBlockListId>".
export const dnsQueryLogLists = sqliteTable(
    "dnsQueryLogLists",
    {
        id: integer("id").primaryKey({ autoIncrement: true }),
        dnsQueryLogId: integer("dnsQueryLogId")
            .notNull()
            .references(() => dnsQueryLog.id, { onDelete: "cascade" }),
        orgId: text("orgId").notNull(),
        listKey: text("listKey").notNull(),
        timestamp: integer("timestamp").notNull() // copied from dnsQueryLog
    },
    (table) => [
        index("idx_dnsQueryLogLists_log").on(table.dnsQueryLogId),
        index("idx_dnsQueryLogLists_org_list_timestamp").on(
            table.orgId,
            table.listKey,
            table.timestamp
        ),
        index("idx_dnsQueryLogLists_timestamp").on(table.timestamp)
    ]
);

// AI app governance. A list either blocks its apps or regulates them with
// guardrails, and can send regulated API traffic through an inference
// (AI gateway) site resource instead of straight to the provider.
export const aiAppLists = sqliteTable(
    "aiAppLists",
    {
        aiAppListId: integer("aiAppListId").primaryKey({
            autoIncrement: true
        }),
        orgId: text("orgId")
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        name: text("name").notNull(),
        description: text("description"),
        // "block" or "regulate", fixed when the list is created
        mode: text("mode").$type<"block" | "regulate">().notNull(),
        apps: text("apps").notNull().default("[]"), // JSON array of catalog app ids
        secretsEnabled: integer("secretsEnabled", { mode: "boolean" })
            .notNull()
            .default(false),
        secretsAction: text("secretsAction")
            .$type<"block" | "redact" | "detect">()
            .notNull()
            .default("block"),
        regexRules: text("regexRules").notNull().default("[]"), // JSON array of AiRegexRule
        routing: text("routing")
            .$type<"device" | "gateway">()
            .notNull()
            .default("device"),
        gatewaySiteResourceId: integer("gatewaySiteResourceId").references(
            () => siteResources.siteResourceId,
            { onDelete: "set null" }
        ),
        updatedAt: integer("updatedAt").notNull() // epoch seconds
    },
    (table) => [
        index("idx_aiAppLists_orgId").on(table.orgId),
        index("idx_aiAppLists_gateway").on(table.gatewaySiteResourceId)
    ]
);

export const roleAiGovernance = sqliteTable("roleAiGovernance", {
    roleId: integer("roleId")
        .primaryKey()
        .references(() => roles.roleId, { onDelete: "cascade" }),
    orgId: text("orgId")
        .notNull()
        .references(() => orgs.orgId, { onDelete: "cascade" }),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    // Regulated apps need an approved request per user before they work
    requireApproval: integer("requireApproval", { mode: "boolean" })
        .notNull()
        .default(false)
});

export const roleAiAppLists = sqliteTable(
    "roleAiAppLists",
    {
        roleId: integer("roleId")
            .notNull()
            .references(() => roles.roleId, { onDelete: "cascade" }),
        aiAppListId: integer("aiAppListId")
            .notNull()
            .references(() => aiAppLists.aiAppListId, {
                onDelete: "cascade"
            })
    },
    (table) => [
        primaryKey({ columns: [table.roleId, table.aiAppListId] }),
        index("idx_roleAiAppLists_list").on(table.aiAppListId)
    ]
);

// AI app governance events reported by olm, aggregated per client, app,
// action and reporting batch. Only rule names are stored, never matched text.
// clientId and userId are not foreign keys because this table can live in a
// separate logs database.
export const aiGovernanceLog = sqliteTable(
    "aiGovernanceLog",
    {
        id: integer("id").primaryKey({ autoIncrement: true }),
        orgId: text("orgId")
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        clientId: integer("clientId"),
        userId: text("userId"),
        appId: text("appId").notNull(),
        // "allowed" | "blocked" | "redacted" | "detected" | "pending" | "upstream"
        action: text("action").notNull(),
        rules: text("rules"), // JSON array of rule names that matched
        host: text("host"),
        count: integer("count").notNull(),
        timestamp: integer("timestamp").notNull() // epoch seconds, first seen in the batch
    },
    (table) => [
        index("idx_aiGovernanceLog_timestamp").on(table.timestamp),
        index("idx_aiGovernanceLog_org_timestamp").on(
            table.orgId,
            table.timestamp
        )
    ]
);

export const trialNotifications = sqliteTable("trialNotifications", {
    notificationId: integer("notificationId").primaryKey({
        autoIncrement: true
    }),
    subscriptionId: text("subscriptionId")
        .notNull()
        .references(() => subscriptions.subscriptionId, {
            onDelete: "cascade"
        }),
    notificationType: text("notificationType").notNull(), // trial_ending_5d, trial_ending_24h, trial_ended
    sentAt: integer("sentAt").notNull()
});

// Logs the aggregated prompt + response for a single AI gateway request, for
// session replay. One row per request (not per streaming chunk). `sessionId`
// is a fresh random id per row for now - no cross-request correlation yet,
// but the column exists so a future pass can link multiple rows into a real
// multi-turn session.
export const aiSessionLog = sqliteTable(
    "aiSessionLog",
    {
        id: integer("id").primaryKey({ autoIncrement: true }),
        sessionId: text("sessionId").notNull(),
        orgId: text("orgId").references(() => orgs.orgId, {
            onDelete: "cascade"
        }),
        providerId: integer("providerId").references(
            () => aiProviders.providerId,
            { onDelete: "set null" }
        ),
        capability: text("capability").notNull(),
        resourceId: integer("resourceId").references(
            () => resources.resourceId,
            { onDelete: "set null" }
        ),
        siteResourceId: integer("siteResourceId").references(
            () => siteResources.siteResourceId,
            { onDelete: "set null" }
        ),
        userId: text("userId").references(() => users.userId, {
            onDelete: "set null"
        }),
        virtualApiKeyId: text("virtualApiKeyId").references(
            () => virtualApiKeys.virtualApiKeyId,
            { onDelete: "set null" }
        ),
        requestedModel: text("requestedModel"),
        isStream: integer("isStream", { mode: "boolean" })
            .notNull()
            .default(false),
        requestBody: text("requestBody"),
        responseBody: text("responseBody"),
        // Capability-agnostic message transcript (JSON-encoded
        // NormalizedAiMessage[] from server/lib/aiMessageNormalization.ts),
        // computed at write time so search/display never need per-capability
        // parsing logic. Null when normalization couldn't recognize the
        // shape - callers fall back to requestBody/responseBody.
        normalizedRequest: text("normalizedRequest"),
        normalizedResponse: text("normalizedResponse"),
        // True if any of the request/response (raw or normalized) fields
        // were cut short at AI_SESSION_LOG_MAX_BODY_CHARS before storage.
        truncated: integer("truncated", { mode: "boolean" })
            .notNull()
            .default(false),
        statusCode: integer("statusCode"),
        createdAt: integer("createdAt").notNull() // epoch seconds
    },
    (t) => [
        index("idx_ai_session_log_org_created").on(t.orgId, t.createdAt),
        index("idx_ai_session_log_org_provider_created").on(
            t.orgId,
            t.providerId,
            t.createdAt
        ),
        index("idx_ai_session_log_org_resource_created").on(
            t.orgId,
            t.resourceId,
            t.createdAt
        ),
        index("idx_ai_session_log_org_site_resource_created").on(
            t.orgId,
            t.siteResourceId,
            t.createdAt
        ),
        index("idx_ai_session_log_org_user_created").on(
            t.orgId,
            t.userId,
            t.createdAt
        ),
        index("idx_ai_session_log_org_virtual_api_key_created").on(
            t.orgId,
            t.virtualApiKeyId,
            t.createdAt
        ),
        index("idx_ai_session_log_session").on(t.sessionId)
    ]
);

// One row per SSH connection to a site's native SSH server. Newt reports a
// long-running session once per flush, so rows are upserted on
// (siteId, sessionId) and commandCount accumulates across flushes.
export const sshSessionLog = sqliteTable(
    "sshSessionLog",
    {
        id: integer("id").primaryKey({ autoIncrement: true }),
        sessionId: text("sessionId").notNull(),
        orgId: text("orgId")
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        siteId: integer("siteId")
            .notNull()
            .references(() => sites.siteId, { onDelete: "cascade" }),
        siteResourceId: integer("siteResourceId").references(
            () => siteResources.siteResourceId,
            { onDelete: "set null" }
        ),
        // public resource, for sessions opened through the browser gateway
        resourceId: integer("resourceId").references(
            () => resources.resourceId,
            { onDelete: "set null" }
        ),
        clientId: integer("clientId").references(() => clients.clientId, {
            onDelete: "set null"
        }),
        userId: text("userId").references(() => users.userId, {
            onDelete: "set null"
        }),
        transport: text("transport").notNull().default("ssh"), // ssh or browser
        sourceAddr: text("sourceAddr").notNull(),
        destAddr: text("destAddr").notNull(),
        username: text("username").notNull(), // system user on the host
        authMethod: text("authMethod"), // publickey, certificate, password
        keyFingerprint: text("keyFingerprint"),
        certKeyId: text("certKeyId"),
        commandCount: integer("commandCount").notNull().default(0),
        startedAt: integer("startedAt").notNull(), // epoch seconds
        endedAt: integer("endedAt"),
        // Server time (epoch seconds) when endedAt was first recorded; ended
        // sessions are streamed in this order
        endedLoggedAt: integer("endedLoggedAt")
    },
    (t) => [
        uniqueIndex("idx_ssh_session_log_site_session").on(
            t.siteId,
            t.sessionId
        ),
        index("idx_ssh_session_log_org_ended_logged").on(
            t.orgId,
            t.endedLoggedAt
        ),
        index("idx_ssh_session_log_org_started").on(t.orgId, t.startedAt),
        index("idx_ssh_session_log_org_site_resource_started").on(
            t.orgId,
            t.siteResourceId,
            t.startedAt
        ),
        index("idx_ssh_session_log_org_resource_started").on(
            t.orgId,
            t.resourceId,
            t.startedAt
        ),
        index("idx_ssh_session_log_org_user_started").on(
            t.orgId,
            t.userId,
            t.startedAt
        )
    ]
);

export const sshCommandLog = sqliteTable(
    "sshCommandLog",
    {
        id: integer("id").primaryKey({ autoIncrement: true }),
        sshSessionLogId: integer("sshSessionLogId")
            .notNull()
            .references(() => sshSessionLog.id, { onDelete: "cascade" }),
        orgId: text("orgId")
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        command: text("command").notNull(),
        channel: text("channel").notNull(), // shell or exec
        // Interactive line edited with history recall or tab completion, so
        // the reconstructed text may differ from what the shell ran.
        inexact: integer("inexact", { mode: "boolean" })
            .notNull()
            .default(false),
        timestamp: integer("timestamp").notNull() // epoch seconds
    },
    (t) => [
        index("idx_ssh_command_log_session_timestamp").on(
            t.sshSessionLogId,
            t.timestamp
        ),
        index("idx_ssh_command_log_org_timestamp").on(t.orgId, t.timestamp)
    ]
);
// Marks a dashboard session that must log in again before it can get a new
// SSO session for a resource, set when an admin revokes that resource session.
export const resourceSessionReauth = sqliteTable(
    "resourceSessionReauth",
    {
        userSessionId: text("userSessionId")
            .notNull()
            .references(() => sessions.sessionId, { onDelete: "cascade" }),
        resourceId: integer("resourceId")
            .notNull()
            .references(() => resources.resourceId, { onDelete: "cascade" }),
        revokedAt: integer("revokedAt").notNull()
    },
    (table) => [
        primaryKey({ columns: [table.userSessionId, table.resourceId] })
    ]
);

export type Approval = InferSelectModel<typeof approvals>;
export type Limit = InferSelectModel<typeof limits>;
export type Account = InferSelectModel<typeof account>;
export type DnsChallenge = InferSelectModel<typeof dnsChallenge>;
export type CustomDnsRecord = InferSelectModel<typeof customDnsRecords>;
export type Customer = InferSelectModel<typeof customers>;
export type Subscription = InferSelectModel<typeof subscriptions>;
export type SubscriptionItem = InferSelectModel<typeof subscriptionItems>;
export type Usage = InferSelectModel<typeof usage>;
export type UsageLimit = InferSelectModel<typeof limits>;
export type AccountDomain = InferSelectModel<typeof accountDomains>;
export type UsageNotification = InferSelectModel<typeof usageNotifications>;
export type RemoteExitNode = InferSelectModel<typeof remoteExitNodes>;
export type RemoteExitNodeSession = InferSelectModel<
    typeof remoteExitNodeSessions
>;
export type ExitNodeOrg = InferSelectModel<typeof exitNodeOrgs>;
export type LoginPage = InferSelectModel<typeof loginPage>;
export type LoginPageBranding = InferSelectModel<typeof loginPageBranding>;
export type ActionAuditLog = InferSelectModel<typeof actionAuditLog>;
export type AccessAuditLog = InferSelectModel<typeof accessAuditLog>;
export type ConnectionAuditLog = InferSelectModel<typeof connectionAuditLog>;
export type BannedEmail = InferSelectModel<typeof bannedEmails>;
export type BannedIp = InferSelectModel<typeof bannedIps>;
export type SiteProvisioningKey = InferSelectModel<typeof siteProvisioningKeys>;
export type EventStreamingDestination = InferSelectModel<
    typeof eventStreamingDestinations
>;
export type EventStreamingCursor = InferSelectModel<
    typeof eventStreamingCursors
>;
export type AlertResources = InferSelectModel<typeof alertResources>;
export type AlertLabels = InferSelectModel<typeof alertLabels>;
export type AlertHealthChecks = InferSelectModel<typeof alertHealthChecks>;
export type AlertSites = InferSelectModel<typeof alertSites>;
export type AlertRule = InferSelectModel<typeof alertRules>;
export type AlertEmailAction = InferSelectModel<typeof alertEmailActions>;
export type AlertEmailRecipient = InferSelectModel<typeof alertEmailRecipients>;
export type AlertWebhookAction = InferSelectModel<typeof alertWebhookActions>;
export type TrialNotification = InferSelectModel<typeof trialNotifications>;
export type AiSessionLog = InferSelectModel<typeof aiSessionLog>;
export type SshSessionLog = InferSelectModel<typeof sshSessionLog>;
export type SshCommandLog = InferSelectModel<typeof sshCommandLog>;
export type ResourceSessionReauth = InferSelectModel<
    typeof resourceSessionReauth
>;
export type RoleClientSettings = InferSelectModel<typeof roleClientSettings>;
export type DnsBlockList = InferSelectModel<typeof dnsBlockLists>;
export type DnsBlockPageSettings = InferSelectModel<
    typeof dnsBlockPageSettings
>;
export type DnsQueryLog = InferSelectModel<typeof dnsQueryLog>;
export type DnsQueryLogList = InferSelectModel<typeof dnsQueryLogLists>;
export type AiAppList = InferSelectModel<typeof aiAppLists>;
export type RoleAiGovernance = InferSelectModel<typeof roleAiGovernance>;
export type AiGovernanceLog = InferSelectModel<typeof aiGovernanceLog>;
