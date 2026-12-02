import {
    pgTable,
    serial,
    varchar,
    unique,
    boolean,
    integer,
    bigint,
    real,
    text,
    index,
    primaryKey,
    uniqueIndex
} from "drizzle-orm/pg-core";
import { InferSelectModel, sql } from "drizzle-orm";
import {
    domains,
    orgs,
    targets,
    roles,
    users,
    exitNodes,
    resources,
    siteResources,
    targetHealthCheck,
    sites,
    clients,
    sessions,
    labels,
    aiProviders,
    virtualApiKeys
} from "./schema";

export const dnsChallenge = pgTable("dnsChallenges", {
    dnsChallengeId: serial("dnsChallengeId").primaryKey(),
    domain: varchar("domain", { length: 255 }).notNull(),
    token: varchar("token", { length: 255 }).notNull(),
    keyAuthorization: varchar("keyAuthorization", { length: 1000 }).notNull(),
    createdAt: bigint("createdAt", { mode: "number" }).notNull(),
    expiresAt: bigint("expiresAt", { mode: "number" }).notNull(),
    completed: boolean("completed").default(false)
});

// User-defined records served by the authoritative DNS server for a domain
// delegated to Pangolin (type "ns"). fullDomain is the lowercase FQDN without
// a trailing dot, precomputed so the DNS server can look records up directly.
export const customDnsRecords = pgTable(
    "customDnsRecords",
    {
        customDnsRecordId: serial("customDnsRecordId").primaryKey(),
        domainId: varchar("domainId")
            .notNull()
            .references(() => domains.domainId, { onDelete: "cascade" }),
        name: varchar("name", { length: 255 }).notNull(), // relative to the domain, "@" for the apex
        fullDomain: varchar("fullDomain", { length: 255 }).notNull(),
        type: varchar("type", { length: 10 })
            .$type<"A" | "AAAA" | "CNAME" | "MX" | "NS" | "SRV" | "TXT">()
            .notNull(),
        values: text("values").notNull(), // JSON array of strings, one resource record each
        ttl: integer("ttl").notNull().default(300),
        priority: integer("priority"), // MX and SRV
        weight: integer("weight"), // SRV
        port: integer("port"), // SRV
        enabled: boolean("enabled").notNull().default(true),
        createdAt: bigint("createdAt", { mode: "number" }).notNull(),
        updatedAt: bigint("updatedAt", { mode: "number" }).notNull()
    },
    (t) => [
        index("idx_customDnsRecords_fullDomain").on(t.fullDomain),
        index("idx_customDnsRecords_domainId").on(t.domainId)
    ]
);

export const account = pgTable("account", {
    accountId: serial("accountId").primaryKey(),
    userId: varchar("userId")
        .notNull()
        .references(() => users.userId, { onDelete: "cascade" })
});

export const customers = pgTable("customers", {
    customerId: varchar("customerId", { length: 255 }).primaryKey().notNull(),
    orgId: varchar("orgId", { length: 255 })
        .notNull()
        .references(() => orgs.orgId, { onDelete: "cascade" }),
    // accountId: integer("accountId")
    //     .references(() => account.accountId, { onDelete: "cascade" }), // Optional, if using accounts
    email: varchar("email", { length: 255 }),
    name: varchar("name", { length: 255 }),
    phone: varchar("phone", { length: 50 }),
    address: text("address"),
    createdAt: bigint("createdAt", { mode: "number" }).notNull(),
    updatedAt: bigint("updatedAt", { mode: "number" }).notNull()
});

export const subscriptions = pgTable("subscriptions", {
    subscriptionId: varchar("subscriptionId", { length: 255 })
        .primaryKey()
        .notNull(),
    customerId: varchar("customerId", { length: 255 })
        .notNull()
        .references(() => customers.customerId, { onDelete: "cascade" }),
    status: varchar("status", { length: 50 }).notNull().default("active"), // active, past_due, canceled, unpaid
    canceledAt: bigint("canceledAt", { mode: "number" }),
    createdAt: bigint("createdAt", { mode: "number" }).notNull(),
    updatedAt: bigint("updatedAt", { mode: "number" }),
    version: integer("version"),
    billingCycleAnchor: bigint("billingCycleAnchor", { mode: "number" }),
    expiresAt: bigint("expiresAt", { mode: "number" }),
    trial: boolean("trial").default(false),
    type: varchar("type", { length: 50 }), // tier1, tier2, tier3, or license
    override: boolean("override").default(false)
});

export const subscriptionItems = pgTable("subscriptionItems", {
    subscriptionItemId: serial("subscriptionItemId").primaryKey(),
    stripeSubscriptionItemId: varchar("stripeSubscriptionItemId", {
        length: 255
    }),
    subscriptionId: varchar("subscriptionId", { length: 255 })
        .notNull()
        .references(() => subscriptions.subscriptionId, {
            onDelete: "cascade"
        }),
    planId: varchar("planId", { length: 255 }).notNull(),
    priceId: varchar("priceId", { length: 255 }),
    featureId: varchar("featureId", { length: 255 }),
    meterId: varchar("meterId", { length: 255 }),
    unitAmount: real("unitAmount"),
    tiers: text("tiers"),
    interval: varchar("interval", { length: 50 }),
    currentPeriodStart: bigint("currentPeriodStart", { mode: "number" }),
    currentPeriodEnd: bigint("currentPeriodEnd", { mode: "number" }),
    name: varchar("name", { length: 255 })
});

export const accountDomains = pgTable("accountDomains", {
    accountId: integer("accountId")
        .notNull()
        .references(() => account.accountId, { onDelete: "cascade" }),
    domainId: varchar("domainId")
        .notNull()
        .references(() => domains.domainId, { onDelete: "cascade" })
});

export const usage = pgTable("usage", {
    usageId: varchar("usageId", { length: 255 }).primaryKey(),
    featureId: varchar("featureId", { length: 255 }).notNull(),
    orgId: varchar("orgId")
        .references(() => orgs.orgId, { onDelete: "cascade" })
        .notNull(),
    meterId: varchar("meterId", { length: 255 }),
    instantaneousValue: real("instantaneousValue"),
    latestValue: real("latestValue").notNull(),
    previousValue: real("previousValue"),
    updatedAt: bigint("updatedAt", { mode: "number" }).notNull(),
    rolledOverAt: bigint("rolledOverAt", { mode: "number" }),
    nextRolloverAt: bigint("nextRolloverAt", { mode: "number" })
});

export const limits = pgTable("limits", {
    limitId: varchar("limitId", { length: 255 }).primaryKey(),
    featureId: varchar("featureId", { length: 255 }).notNull(),
    orgId: varchar("orgId")
        .references(() => orgs.orgId, {
            onDelete: "cascade"
        })
        .notNull(),
    value: real("value"),
    override: boolean("override").default(false),
    description: text("description")
});

export const usageNotifications = pgTable("usageNotifications", {
    notificationId: serial("notificationId").primaryKey(),
    orgId: varchar("orgId")
        .notNull()
        .references(() => orgs.orgId, { onDelete: "cascade" }),
    featureId: varchar("featureId", { length: 255 }).notNull(),
    limitId: varchar("limitId", { length: 255 }).notNull(),
    notificationType: varchar("notificationType", { length: 50 }).notNull(),
    sentAt: bigint("sentAt", { mode: "number" }).notNull()
});

export const domainNamespaces = pgTable("domainNamespaces", {
    domainNamespaceId: varchar("domainNamespaceId", {
        length: 255
    }).primaryKey(),
    domainId: varchar("domainId")
        .references(() => domains.domainId, {
            onDelete: "set null"
        })
        .notNull()
});

export const exitNodeOrgs = pgTable("exitNodeOrgs", {
    exitNodeId: integer("exitNodeId")
        .notNull()
        .references(() => exitNodes.exitNodeId, { onDelete: "cascade" }),
    orgId: text("orgId")
        .notNull()
        .references(() => orgs.orgId, { onDelete: "cascade" })
});

export const remoteExitNodes = pgTable("remoteExitNode", {
    remoteExitNodeId: varchar("id").primaryKey(),
    secretHash: varchar("secretHash").notNull(),
    dateCreated: varchar("dateCreated").notNull(),
    version: varchar("version"),
    secondaryVersion: varchar("secondaryVersion"), // This is to detect the new nodes after the transition to pangolin-node
    exitNodeId: integer("exitNodeId").references(() => exitNodes.exitNodeId, {
        onDelete: "cascade"
    })
});

export const remoteExitNodeResources = pgTable("remoteExitNodeResources", {
    remoteExitNodeResourceId: serial("remoteExitNodeResourceId").primaryKey(),
    remoteExitNodeId: varchar("remoteExitNodeId")
        .notNull()
        .references(() => remoteExitNodes.remoteExitNodeId, {
            onDelete: "cascade"
        }),
    destination: varchar("destination").notNull() // a cidr range
});

export const remoteExitNodePreferenceLabels = pgTable(
    // this controls what sites are enforced to connect to this node
    "remoteExitNodePreferenceLabels",
    {
        remoteExitNodePreferenceLabelId: serial(
            "remoteExitNodePreferenceLabelId"
        ).primaryKey(),
        remoteExitNodeId: varchar("remoteExitNodeId")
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
        unique("remote_exit_node_preference_label_uniq").on(
            t.remoteExitNodeId,
            t.labelId
        )
    ]
);

export const remoteExitNodeSessions = pgTable("remoteExitNodeSession", {
    sessionId: varchar("id").primaryKey(),
    remoteExitNodeId: varchar("remoteExitNodeId")
        .notNull()
        .references(() => remoteExitNodes.remoteExitNodeId, {
            onDelete: "cascade"
        }),
    expiresAt: bigint("expiresAt", { mode: "number" }).notNull()
});

export const loginPage = pgTable(
    "loginPage",
    {
        loginPageId: serial("loginPageId").primaryKey(),
        subdomain: varchar("subdomain"),
        fullDomain: varchar("fullDomain"),
        exitNodeId: integer("exitNodeId").references(
            () => exitNodes.exitNodeId,
            {
                onDelete: "set null"
            }
        ),
        domainId: varchar("domainId").references(() => domains.domainId, {
            onDelete: "set null"
        })
    },
    (t) => [
        index("idx_loginpage_fulldomain")
            .on(t.fullDomain)
            .where(sql`${t.fullDomain} IS NOT NULL`)
    ]
);

export const loginPageOrg = pgTable("loginPageOrg", {
    loginPageId: integer("loginPageId")
        .notNull()
        .references(() => loginPage.loginPageId, { onDelete: "cascade" }),
    orgId: varchar("orgId")
        .notNull()
        .references(() => orgs.orgId, { onDelete: "cascade" })
});

export const loginPageBranding = pgTable("loginPageBranding", {
    loginPageBrandingId: serial("loginPageBrandingId").primaryKey(),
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

export const loginPageBrandingOrg = pgTable("loginPageBrandingOrg", {
    loginPageBrandingId: integer("loginPageBrandingId")
        .notNull()
        .references(() => loginPageBranding.loginPageBrandingId, {
            onDelete: "cascade"
        }),
    orgId: varchar("orgId")
        .notNull()
        .references(() => orgs.orgId, { onDelete: "cascade" })
});

export const sessionTransferToken = pgTable("sessionTransferToken", {
    token: varchar("token").primaryKey(),
    sessionId: varchar("sessionId")
        .notNull()
        .references(() => sessions.sessionId, {
            onDelete: "cascade"
        }),
    encryptedSession: text("encryptedSession").notNull(),
    expiresAt: bigint("expiresAt", { mode: "number" }).notNull()
});

export const actionAuditLog = pgTable(
    "actionAuditLog",
    {
        id: serial("id").primaryKey(),
        timestamp: bigint("timestamp", { mode: "number" }).notNull(), // this is EPOCH time in seconds
        orgId: varchar("orgId")
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        actorType: varchar("actorType", { length: 50 }).notNull(),
        actor: varchar("actor", { length: 255 }).notNull(),
        actorId: varchar("actorId", { length: 255 }).notNull(),
        action: varchar("action", { length: 100 }).notNull(),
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

export const accessAuditLog = pgTable(
    "accessAuditLog",
    {
        id: serial("id").primaryKey(),
        timestamp: bigint("timestamp", { mode: "number" }).notNull(), // this is EPOCH time in seconds
        orgId: varchar("orgId")
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        actorType: varchar("actorType", { length: 50 }),
        actor: varchar("actor", { length: 255 }),
        actorId: varchar("actorId", { length: 255 }),
        resourceId: integer("resourceId"),
        siteResourceId: integer("siteResourceId"),
        ip: varchar("ip", { length: 45 }),
        type: varchar("type", { length: 100 }).notNull(),
        action: boolean("action").notNull(),
        location: text("location"),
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

export const connectionAuditLog = pgTable(
    "connectionAuditLog",
    {
        id: serial("id").primaryKey(),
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

export const approvals = pgTable("approvals", {
    approvalId: serial("approvalId").primaryKey(),
    timestamp: integer("timestamp").notNull(), // this is EPOCH time in seconds
    orgId: varchar("orgId")
        .references(() => orgs.orgId, {
            onDelete: "cascade"
        })
        .notNull(),
    clientId: integer("clientId").references(() => clients.clientId, {
        onDelete: "cascade"
    }), // clients reference user devices (in this case)
    userId: varchar("userId")
        .references(() => users.userId, {
            // optionally tied to a user and in this case delete when the user deletes
            onDelete: "cascade"
        })
        .notNull(),
    decision: varchar("decision")
        .$type<"approved" | "denied" | "pending">()
        .default("pending")
        .notNull(),
    type: varchar("type")
        .$type<"user_device" | "ai_app" /*| 'proxy' // for later */>()
        .notNull(),
    // Catalog id of the AI app (server/lib/aiApps/catalog.ts) for "ai_app"
    // approvals, which are per user and app rather than per device.
    aiAppId: varchar("aiAppId", { length: 64 })
});

export const bannedEmails = pgTable("bannedEmails", {
    email: varchar("email", { length: 255 }).primaryKey()
});

export const bannedIps = pgTable("bannedIps", {
    ip: varchar("ip", { length: 255 }).primaryKey()
});

export const siteProvisioningKeys = pgTable("siteProvisioningKeys", {
    siteProvisioningKeyId: varchar("siteProvisioningKeyId", {
        length: 255
    }).primaryKey(),
    name: varchar("name", { length: 255 }).notNull(),
    siteProvisioningKeyHash: text("siteProvisioningKeyHash").notNull(),
    lastChars: varchar("lastChars", { length: 4 }).notNull(),
    createdAt: varchar("dateCreated", { length: 255 }).notNull(),
    lastUsed: varchar("lastUsed", { length: 255 }),
    maxBatchSize: integer("maxBatchSize"), // null = no limit
    numUsed: integer("numUsed").notNull().default(0),
    validUntil: varchar("validUntil", { length: 255 }),
    approveNewSites: boolean("approveNewSites").notNull().default(true)
});

export const siteProvisioningKeyOrg = pgTable(
    "siteProvisioningKeyOrg",
    {
        siteProvisioningKeyId: varchar("siteProvisioningKeyId", {
            length: 255
        })
            .notNull()
            .references(() => siteProvisioningKeys.siteProvisioningKeyId, {
                onDelete: "cascade"
            }),
        orgId: varchar("orgId", { length: 255 })
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" })
    },
    (table) => [
        primaryKey({
            columns: [table.siteProvisioningKeyId, table.orgId]
        })
    ]
);

export const eventStreamingDestinations = pgTable(
    "eventStreamingDestinations",
    {
        destinationId: serial("destinationId").primaryKey(),
        orgId: varchar("orgId", { length: 255 })
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        sendConnectionLogs: boolean("sendConnectionLogs")
            .notNull()
            .default(false),
        sendRequestLogs: boolean("sendRequestLogs").notNull().default(false),
        sendActionLogs: boolean("sendActionLogs").notNull().default(false),
        sendAccessLogs: boolean("sendAccessLogs").notNull().default(false),
        sendAISessionLogs: boolean("sendAISessionLogs")
            .notNull()
            .default(false),
        sendDnsLogs: boolean("sendDnsLogs").notNull().default(false),
        sendSshLogs: boolean("sendSshLogs").notNull().default(false), // SSH sessions and commands
        type: varchar("type", { length: 50 }).notNull(), // e.g. "http", "kafka", etc.
        config: text("config").notNull(), // JSON string with the configuration for the destination
        enabled: boolean("enabled").notNull().default(true),
        lastError: text("lastError"), // last send error message, null if healthy
        lastErrorAt: bigint("lastErrorAt", { mode: "number" }), // epoch ms of last error, null if healthy
        createdAt: bigint("createdAt", { mode: "number" }).notNull(),
        updatedAt: bigint("updatedAt", { mode: "number" }).notNull()
    }
);

export const eventStreamingCursors = pgTable(
    "eventStreamingCursors",
    {
        cursorId: serial("cursorId").primaryKey(),
        destinationId: integer("destinationId")
            .notNull()
            .references(() => eventStreamingDestinations.destinationId, {
                onDelete: "cascade"
            }),
        logType: varchar("logType", { length: 50 }).notNull(), // a LogType from server/private/lib/logStreaming/types.ts
        lastSentId: bigint("lastSentId", { mode: "number" })
            .notNull()
            .default(0),
        lastSentAt: bigint("lastSentAt", { mode: "number" }), // epoch milliseconds, null if never sent
        // Second cursor component for log types not streamed in id order
        // (sshSession: endedLoggedAt of the last sent row), null otherwise
        lastSentTimestamp: bigint("lastSentTimestamp", { mode: "number" })
    },
    (table) => [
        uniqueIndex("idx_eventStreamingCursors_dest_type").on(
            table.destinationId,
            table.logType
        )
    ]
);

export const alertRules = pgTable("alertRules", {
    alertRuleId: serial("alertRuleId").primaryKey(),
    orgId: varchar("orgId", { length: 255 })
        .notNull()
        .references(() => orgs.orgId, { onDelete: "cascade" }),
    name: varchar("name", { length: 255 }).notNull(),
    // Single field encodes both source and trigger - no redundancy
    eventType: varchar("eventType", { length: 100 })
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
    // Nullable depending on eventType
    enabled: boolean("enabled").notNull().default(true),
    cooldownSeconds: integer("cooldownSeconds").notNull().default(300),
    allSites: boolean("allSites").notNull().default(false),
    allHealthChecks: boolean("allHealthChecks").notNull().default(false),
    allResources: boolean("allResources").notNull().default(false),
    lastTriggeredAt: bigint("lastTriggeredAt", { mode: "number" }), // nullable
    createdAt: bigint("createdAt", { mode: "number" }).notNull(),
    updatedAt: bigint("updatedAt", { mode: "number" }).notNull()
});

export const alertSites = pgTable("alertSites", {
    alertRuleId: integer("alertRuleId")
        .notNull()
        .references(() => alertRules.alertRuleId, { onDelete: "cascade" }),
    siteId: integer("siteId")
        .notNull()
        .references(() => sites.siteId, { onDelete: "cascade" })
});

export const alertHealthChecks = pgTable("alertHealthChecks", {
    alertRuleId: integer("alertRuleId")
        .notNull()
        .references(() => alertRules.alertRuleId, { onDelete: "cascade" }),
    healthCheckId: integer("healthCheckId")
        .notNull()
        .references(() => targetHealthCheck.targetHealthCheckId, {
            onDelete: "cascade"
        })
});

export const alertResources = pgTable("alertResources", {
    alertRuleId: integer("alertRuleId")
        .notNull()
        .references(() => alertRules.alertRuleId, { onDelete: "cascade" }),
    resourceId: integer("resourceId")
        .notNull()
        .references(() => resources.resourceId, { onDelete: "cascade" })
});

// Rules match any source (site / resource / health check) carrying at least
// one of these labels, in addition to the explicit junction tables above.
export const alertLabels = pgTable("alertLabels", {
    alertRuleId: integer("alertRuleId")
        .notNull()
        .references(() => alertRules.alertRuleId, { onDelete: "cascade" }),
    labelId: integer("labelId")
        .notNull()
        .references(() => labels.labelId, { onDelete: "cascade" })
});

// Separating channels by type avoids the mixed-shape problem entirely
export const alertEmailActions = pgTable("alertEmailActions", {
    emailActionId: serial("emailActionId").primaryKey(),
    alertRuleId: integer("alertRuleId")
        .notNull()
        .references(() => alertRules.alertRuleId, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(true),
    lastSentAt: bigint("lastSentAt", { mode: "number" }) // nullable
});

export const alertEmailRecipients = pgTable("alertEmailRecipients", {
    recipientId: serial("recipientId").primaryKey(),
    emailActionId: integer("emailActionId")
        .notNull()
        .references(() => alertEmailActions.emailActionId, {
            onDelete: "cascade"
        }),
    // At least one of these should be set - enforced at app level
    userId: varchar("userId").references(() => users.userId, {
        onDelete: "cascade"
    }),
    roleId: integer("roleId").references(() => roles.roleId, {
        onDelete: "cascade"
    }),
    email: varchar("email", { length: 255 }) // external emails not tied to a user
});

export const alertWebhookActions = pgTable("alertWebhookActions", {
    webhookActionId: serial("webhookActionId").primaryKey(),
    alertRuleId: integer("alertRuleId")
        .notNull()
        .references(() => alertRules.alertRuleId, { onDelete: "cascade" }),
    webhookUrl: text("webhookUrl").notNull(),
    config: text("config"), // encrypted JSON with auth config (authType, credentials)
    enabled: boolean("enabled").notNull().default(true),
    lastSentAt: bigint("lastSentAt", { mode: "number" }) // nullable
});

export const roleClientSettings = pgTable("roleClientSettings", {
    roleId: integer("roleId")
        .primaryKey()
        .references(() => roles.roleId, { onDelete: "cascade" }),
    orgId: varchar("orgId", { length: 255 })
        .notNull()
        .references(() => orgs.orgId, { onDelete: "cascade" }),
    // Off means clients get nothing from this role, even if values are saved below
    enabled: boolean("enabled").notNull().default(false),
    // For every setting below, null means the server doesn't manage it
    overrideDns: boolean("overrideDns"),
    mtu: integer("mtu"),
    tunnelDns: boolean("tunnelDns"),
    primaryDns: varchar("primaryDns", { length: 255 }),
    secondaryDns: varchar("secondaryDns", { length: 255 }),
    exitNodeTakesPrecedence: boolean("exitNodeTakesPrecedence"),
    exitNodeSiteResourceId: integer("exitNodeSiteResourceId").references(
        () => siteResources.siteResourceId,
        { onDelete: "set null" }
    ),
    // false: the exit node is a default the user can change; true: it is forced
    exitNodeLocked: boolean("exitNodeLocked").notNull().default(false),
    matchDomains: text("matchDomains"), // JSON array of FQDN wildcard patterns
    preferLocalRoutes: boolean("preferLocalRoutes")
});

// DNS blocking. Custom lists are a newline separated set of domains an org
// defines itself; roles pick lists plus built-in categories.
export const dnsBlockLists = pgTable(
    "dnsBlockLists",
    {
        dnsBlockListId: serial("dnsBlockListId").primaryKey(),
        orgId: varchar("orgId", { length: 255 })
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        name: varchar("name", { length: 255 }).notNull(),
        description: varchar("description", { length: 1000 }),
        domains: text("domains").notNull().default(""), // newline separated
        domainCount: integer("domainCount").notNull().default(0),
        // Send browsers to the org's block page instead of failing the lookup
        showBlockPage: boolean("showBlockPage").notNull().default(false),
        // "block" or "allow", fixed when the list is created. An allow list
        // overrides every block list on the same device.
        listType: varchar("listType", { length: 16 })
            .notNull()
            .default("block"),
        // Set for lists fetched from a URL; their domains are replaced on
        // every refresh and can't be edited.
        sourceUrl: varchar("sourceUrl", { length: 2048 }),
        lastFetchedAt: bigint("lastFetchedAt", { mode: "number" }), // epoch seconds
        lastFetchError: varchar("lastFetchError", { length: 1000 }),
        etag: varchar("etag", { length: 255 }),
        skippedLines: integer("skippedLines").notNull().default(0),
        updatedAt: bigint("updatedAt", { mode: "number" }).notNull() // epoch seconds
    },
    (table) => [index("idx_dnsBlockLists_orgId").on(table.orgId)]
);

// Wording of the page users see when they open a blocked site. No row means the
// defaults. Text may contain {{domain}} and {{orgName}} placeholders.
export const dnsBlockPageSettings = pgTable("dnsBlockPageSettings", {
    orgId: varchar("orgId", { length: 255 })
        .primaryKey()
        .references(() => orgs.orgId, { onDelete: "cascade" }),
    title: varchar("title", { length: 255 }),
    message: varchar("message", { length: 2000 }),
    contact: varchar("contact", { length: 1000 })
});

export const roleDnsBlockLists = pgTable(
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
export const dnsQueryLog = pgTable(
    "dnsQueryLog",
    {
        id: serial("id").primaryKey(),
        orgId: varchar("orgId", { length: 255 })
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        clientId: integer("clientId"),
        userId: varchar("userId", { length: 255 }),
        domain: varchar("domain", { length: 255 }).notNull(),
        action: varchar("action", { length: 16 }).notNull(), // "allowed" | "blocked"
        count: integer("count").notNull(),
        timestamp: bigint("timestamp", { mode: "number" }).notNull() // epoch seconds, when the domain was first queried in the batch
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
export const dnsQueryLogLists = pgTable(
    "dnsQueryLogLists",
    {
        id: serial("id").primaryKey(),
        dnsQueryLogId: integer("dnsQueryLogId")
            .notNull()
            .references(() => dnsQueryLog.id, { onDelete: "cascade" }),
        orgId: varchar("orgId", { length: 255 }).notNull(),
        listKey: varchar("listKey", { length: 64 }).notNull(),
        timestamp: bigint("timestamp", { mode: "number" }).notNull() // copied from dnsQueryLog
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
export const aiAppLists = pgTable(
    "aiAppLists",
    {
        aiAppListId: serial("aiAppListId").primaryKey(),
        orgId: varchar("orgId", { length: 255 })
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        name: varchar("name", { length: 255 }).notNull(),
        description: varchar("description", { length: 1000 }),
        // "block" or "regulate", fixed when the list is created
        mode: varchar("mode", { length: 16 })
            .$type<"block" | "regulate">()
            .notNull(),
        apps: text("apps").notNull().default("[]"), // JSON array of catalog app ids
        secretsEnabled: boolean("secretsEnabled").notNull().default(false),
        secretsAction: varchar("secretsAction", { length: 16 })
            .$type<"block" | "redact" | "detect">()
            .notNull()
            .default("block"),
        regexRules: text("regexRules").notNull().default("[]"), // JSON array of AiRegexRule
        routing: varchar("routing", { length: 16 })
            .$type<"device" | "gateway">()
            .notNull()
            .default("device"),
        gatewaySiteResourceId: integer("gatewaySiteResourceId").references(
            () => siteResources.siteResourceId,
            { onDelete: "set null" }
        ),
        updatedAt: bigint("updatedAt", { mode: "number" }).notNull() // epoch seconds
    },
    (table) => [
        index("idx_aiAppLists_orgId").on(table.orgId),
        index("idx_aiAppLists_gateway").on(table.gatewaySiteResourceId)
    ]
);

export const roleAiGovernance = pgTable("roleAiGovernance", {
    roleId: integer("roleId")
        .primaryKey()
        .references(() => roles.roleId, { onDelete: "cascade" }),
    orgId: varchar("orgId", { length: 255 })
        .notNull()
        .references(() => orgs.orgId, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    // Regulated apps need an approved request per user before they work
    requireApproval: boolean("requireApproval").notNull().default(false)
});

export const roleAiAppLists = pgTable(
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
export const aiGovernanceLog = pgTable(
    "aiGovernanceLog",
    {
        id: serial("id").primaryKey(),
        orgId: varchar("orgId", { length: 255 })
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        clientId: integer("clientId"),
        userId: varchar("userId", { length: 255 }),
        appId: varchar("appId", { length: 64 }).notNull(),
        // "allowed" | "blocked" | "redacted" | "detected" | "pending" | "upstream"
        action: varchar("action", { length: 16 }).notNull(),
        rules: text("rules"), // JSON array of rule names that matched
        host: varchar("host", { length: 255 }),
        count: integer("count").notNull(),
        timestamp: bigint("timestamp", { mode: "number" }).notNull() // epoch seconds, first seen in the batch
    },
    (table) => [
        index("idx_aiGovernanceLog_timestamp").on(table.timestamp),
        index("idx_aiGovernanceLog_org_timestamp").on(
            table.orgId,
            table.timestamp
        )
    ]
);

export const trialNotifications = pgTable("trialNotifications", {
    notificationId: serial("notificationId").primaryKey(),
    subscriptionId: varchar("subscriptionId", { length: 255 })
        .notNull()
        .references(() => subscriptions.subscriptionId, {
            onDelete: "cascade"
        }),
    notificationType: varchar("notificationType", { length: 50 }).notNull(), // trial_ending_5d, trial_ending_24h, trial_ended
    sentAt: bigint("sentAt", { mode: "number" }).notNull()
});

// Logs the aggregated prompt + response for a single AI gateway request, for
// session replay. One row per request (not per streaming chunk). `sessionId`
// is a fresh random id per row for now - no cross-request correlation yet,
// but the column exists so a future pass can link multiple rows into a real
// multi-turn session.
export const aiSessionLog = pgTable(
    "aiSessionLog",
    {
        id: serial("id").primaryKey(),
        sessionId: varchar("sessionId").notNull(),
        orgId: varchar("orgId").references(() => orgs.orgId, {
            onDelete: "cascade"
        }),
        providerId: integer("providerId").references(
            () => aiProviders.providerId,
            { onDelete: "set null" }
        ),
        capability: varchar("capability").notNull(),
        resourceId: integer("resourceId").references(
            () => resources.resourceId,
            { onDelete: "set null" }
        ),
        siteResourceId: integer("siteResourceId").references(
            () => siteResources.siteResourceId,
            { onDelete: "set null" }
        ),
        userId: varchar("userId").references(() => users.userId, {
            onDelete: "set null"
        }),
        virtualApiKeyId: varchar("virtualApiKeyId").references(
            () => virtualApiKeys.virtualApiKeyId,
            { onDelete: "set null" }
        ),
        requestedModel: varchar("requestedModel"),
        isStream: boolean("isStream").notNull().default(false),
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
        truncated: boolean("truncated").notNull().default(false),
        statusCode: integer("statusCode"),
        createdAt: bigint("createdAt", { mode: "number" }).notNull() // epoch seconds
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
export const sshSessionLog = pgTable(
    "sshSessionLog",
    {
        id: serial("id").primaryKey(),
        sessionId: varchar("sessionId").notNull(),
        orgId: varchar("orgId")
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
        userId: varchar("userId").references(() => users.userId, {
            onDelete: "set null"
        }),
        transport: varchar("transport").notNull().default("ssh"), // ssh or browser
        sourceAddr: varchar("sourceAddr").notNull(),
        destAddr: varchar("destAddr").notNull(),
        username: varchar("username").notNull(), // system user on the host
        authMethod: varchar("authMethod"), // publickey, certificate, password
        keyFingerprint: varchar("keyFingerprint"),
        certKeyId: varchar("certKeyId"),
        commandCount: integer("commandCount").notNull().default(0),
        startedAt: bigint("startedAt", { mode: "number" }).notNull(), // epoch seconds
        endedAt: bigint("endedAt", { mode: "number" }),
        // Server time (epoch seconds) when endedAt was first recorded; ended
        // sessions are streamed in this order
        endedLoggedAt: bigint("endedLoggedAt", { mode: "number" })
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

export const sshCommandLog = pgTable(
    "sshCommandLog",
    {
        id: serial("id").primaryKey(),
        sshSessionLogId: integer("sshSessionLogId")
            .notNull()
            .references(() => sshSessionLog.id, { onDelete: "cascade" }),
        orgId: varchar("orgId")
            .notNull()
            .references(() => orgs.orgId, { onDelete: "cascade" }),
        command: text("command").notNull(),
        channel: varchar("channel").notNull(), // shell or exec
        // Interactive line edited with history recall or tab completion, so
        // the reconstructed text may differ from what the shell ran.
        inexact: boolean("inexact").notNull().default(false),
        timestamp: bigint("timestamp", { mode: "number" }).notNull() // epoch seconds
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
export const resourceSessionReauth = pgTable(
    "resourceSessionReauth",
    {
        userSessionId: varchar("userSessionId")
            .notNull()
            .references(() => sessions.sessionId, { onDelete: "cascade" }),
        resourceId: integer("resourceId")
            .notNull()
            .references(() => resources.resourceId, { onDelete: "cascade" }),
        revokedAt: bigint("revokedAt", { mode: "number" }).notNull()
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
export type SessionTransferToken = InferSelectModel<
    typeof sessionTransferToken
>;
export type BannedEmail = InferSelectModel<typeof bannedEmails>;
export type BannedIp = InferSelectModel<typeof bannedIps>;
export type SiteProvisioningKey = InferSelectModel<typeof siteProvisioningKeys>;
export type SiteProvisioningKeyOrg = InferSelectModel<
    typeof siteProvisioningKeyOrg
>;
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
export type AlertRules = InferSelectModel<typeof alertRules>;
export type AlertEmailActions = InferSelectModel<typeof alertEmailActions>;
export type AlertEmailRecipients = InferSelectModel<
    typeof alertEmailRecipients
>;
export type AlertWebhookActions = InferSelectModel<typeof alertWebhookActions>;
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
