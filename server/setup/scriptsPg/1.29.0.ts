import { db } from "@server/db/pg/driver";
import { sql } from "drizzle-orm";

const version = "1.29.0";

export default async function migration() {
    console.log(`Running setup script ${version}...`);

    try {
        await db.execute(sql`BEGIN`);

        await db.execute(sql`
            CREATE TABLE "aiGovernanceLog" (
                "id" serial PRIMARY KEY NOT NULL,
                "orgId" varchar(255) NOT NULL,
                "clientId" integer,
                "userId" varchar(255),
                "appId" varchar(64),
                "resourceId" integer,
                "siteResourceId" integer,
                "virtualApiKeyId" varchar(255),
                "action" varchar(16) NOT NULL,
                "rules" text,
                "host" varchar(255),
                "count" integer NOT NULL,
                "timestamp" bigint NOT NULL
            );
        `);

        await db.execute(sql`
            CREATE TABLE "aiAppLists" (
                "aiAppListId" serial PRIMARY KEY NOT NULL,
                "orgId" varchar(255) NOT NULL,
                "name" varchar(255) NOT NULL,
                "description" varchar(1000),
                "mode" varchar(16) NOT NULL,
                "apps" text DEFAULT '[]' NOT NULL,
                "routing" varchar(16) DEFAULT 'device' NOT NULL,
                "gatewaySiteResourceId" integer,
                "updatedAt" bigint NOT NULL
            );
        `);

        await db.execute(sql`
            CREATE TABLE "aiGuardrails" (
                "guardrailId" serial PRIMARY KEY NOT NULL,
                "orgId" varchar NOT NULL,
                "providerId" integer,
                "modelId" integer,
                "resourceId" integer,
                "siteResourceId" integer,
                "roleId" integer,
                "virtualApiKeyId" varchar,
                "secretsEnabled" boolean DEFAULT false NOT NULL,
                "secretsAction" varchar(16) DEFAULT 'block' NOT NULL,
                "piiDetectors" text DEFAULT '[]' NOT NULL,
                "regexRules" text DEFAULT '[]' NOT NULL,
                "enabled" boolean DEFAULT true NOT NULL,
                "createdAt" bigint NOT NULL,
                "updatedAt" bigint NOT NULL,
                CONSTRAINT "ai_guardrail_provider_uniq" UNIQUE("providerId"),
                CONSTRAINT "ai_guardrail_model_uniq" UNIQUE("modelId"),
                CONSTRAINT "ai_guardrail_resource_uniq" UNIQUE("resourceId"),
                CONSTRAINT "ai_guardrail_site_resource_uniq" UNIQUE("siteResourceId"),
                CONSTRAINT "ai_guardrail_role_uniq" UNIQUE("roleId"),
                CONSTRAINT "ai_guardrail_virtual_api_key_uniq" UNIQUE("virtualApiKeyId")
            );
        `);

        await db.execute(sql`
            CREATE TABLE "roleAiAppLists" (
                "roleId" integer NOT NULL,
                "aiAppListId" integer NOT NULL,
                CONSTRAINT "roleAiAppLists_roleId_aiAppListId_pk" PRIMARY KEY("roleId","aiAppListId")
            );
        `);

        await db.execute(sql`
            CREATE TABLE "roleAiGovernance" (
                "roleId" integer PRIMARY KEY NOT NULL,
                "orgId" varchar(255) NOT NULL,
                "enabled" boolean DEFAULT false NOT NULL,
                "requireApproval" boolean DEFAULT false NOT NULL
            );
        `);

        await db.execute(sql`
            CREATE TABLE "sessionIdpTokens" (
                "sessionId" varchar PRIMARY KEY NOT NULL,
                "idpId" integer NOT NULL,
                "idToken" text NOT NULL
            );
        `);

        await db.execute(sql`
            CREATE TABLE "mcpOAuthClients" (
                "clientId" varchar PRIMARY KEY NOT NULL,
                "clientName" text,
                "metadata" text NOT NULL,
                "createdAt" bigint NOT NULL
            );
        `);

        await db.execute(sql`
            CREATE TABLE "mcpOAuthAuthorizationRequests" (
                "requestId" varchar PRIMARY KEY NOT NULL,
                "clientId" varchar NOT NULL,
                "redirectUri" text NOT NULL,
                "codeChallenge" text NOT NULL,
                "state" text,
                "scope" text,
                "resource" text,
                "expiresAt" bigint NOT NULL
            );
        `);

        await db.execute(sql`
            CREATE TABLE "mcpOAuthGrants" (
                "grantId" varchar PRIMARY KEY NOT NULL,
                "clientId" varchar NOT NULL,
                "userId" varchar NOT NULL,
                "readOnly" boolean DEFAULT false NOT NULL,
                "serverAdmin" boolean DEFAULT false NOT NULL,
                "resource" text,
                "createdAt" bigint NOT NULL,
                "lastUsedAt" bigint,
                "signedInAt" bigint
            );
        `);

        await db.execute(sql`
            CREATE TABLE "mcpOAuthCodes" (
                "codeHash" varchar PRIMARY KEY NOT NULL,
                "grantId" varchar NOT NULL,
                "redirectUri" text NOT NULL,
                "codeChallenge" text NOT NULL,
                "expiresAt" bigint NOT NULL
            );
        `);

        await db.execute(sql`
            CREATE TABLE "mcpOAuthTokens" (
                "tokenHash" varchar PRIMARY KEY NOT NULL,
                "grantId" varchar NOT NULL,
                "type" varchar NOT NULL,
                "expiresAt" bigint NOT NULL,
                "usedAt" bigint
            );
        `);

        await db.execute(
            sql`ALTER TABLE "aiSessionLog" ADD COLUMN "upstreamCapability" varchar;`
        );
        await db.execute(
            sql`ALTER TABLE "approvals" ADD COLUMN "aiAppId" varchar(64);`
        );
        await db.execute(
            sql`ALTER TABLE "loginPageBranding" ADD COLUMN "enabled" boolean DEFAULT true NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "aiModels" ADD COLUMN "upstreamModelKey" varchar;`
        );
        await db.execute(
            sql`ALTER TABLE "aiModels" ADD COLUMN "defaultMaxTokens" integer;`
        );
        await db.execute(
            sql`ALTER TABLE "aiProviders" ADD COLUMN "dropUnsupportedParams" boolean DEFAULT true NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "exitNodes" ADD COLUMN "fixed" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "hostMeta" ADD COLUMN "lastStartupTelemetryAt" bigint;`
        );
        await db.execute(
            sql`ALTER TABLE "idpOidcConfig" ADD COLUMN "rpLogoutEnabled" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "idpOidcConfig" ADD COLUMN "endSessionUrl" varchar;`
        );
        await db.execute(
            sql`ALTER TABLE "idpOrg" ADD COLUMN "lastSyncUsersUnreadable" integer;`
        );
        await db.execute(
            sql`ALTER TABLE "idpOrg" ADD COLUMN "lastSyncUsersUnidentified" integer;`
        );
        await db.execute(
            sql`ALTER TABLE "olms" ADD COLUMN "blocked" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "orgs" ADD COLUMN "settingsLogRetentionDaysAiGovernance" integer DEFAULT 0 NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "orgs" ADD COLUMN "approvalEmailsEnabled" boolean DEFAULT true NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "orgs" ADD COLUMN "requestLogsRateLimitedAt" bigint;`
        );
        await db.execute(
            sql`ALTER TABLE "orgs" ADD COLUMN "connectionLogsRateLimitedAt" bigint;`
        );
        await db.execute(
            sql`ALTER TABLE "orgs" ADD COLUMN "dnsLogsRateLimitedAt" bigint;`
        );
        await db.execute(
            sql`ALTER TABLE "resources" ADD COLUMN "allowAiTranslation" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "resources" ADD COLUMN "requestLogging" boolean DEFAULT true NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "siteResources" ADD COLUMN "jit" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "siteResources" ADD COLUMN "allowAiTranslation" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "sites" ADD COLUMN "requireFixedExitNode" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "sites" ADD COLUMN "bandwidthLimit" varchar;`
        );
        await db.execute(sql`ALTER TABLE "targets" ADD COLUMN "name" varchar;`);
        await db.execute(
            sql`ALTER TABLE "userOrgRoles" ADD COLUMN "manuallyAssigned" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "userOrgs" ADD COLUMN "allowManualRoles" boolean DEFAULT false NOT NULL;`
        );

        await db.execute(
            sql`ALTER TABLE "aiGovernanceLog" ADD CONSTRAINT "aiGovernanceLog_orgId_orgs_orgId_fk" FOREIGN KEY ("orgId") REFERENCES "public"."orgs"("orgId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "aiAppLists" ADD CONSTRAINT "aiAppLists_orgId_orgs_orgId_fk" FOREIGN KEY ("orgId") REFERENCES "public"."orgs"("orgId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "aiAppLists" ADD CONSTRAINT "aiAppLists_gatewaySiteResourceId_siteResources_siteResourceId_fk" FOREIGN KEY ("gatewaySiteResourceId") REFERENCES "public"."siteResources"("siteResourceId") ON DELETE set null ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "aiGuardrails" ADD CONSTRAINT "aiGuardrails_orgId_orgs_orgId_fk" FOREIGN KEY ("orgId") REFERENCES "public"."orgs"("orgId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "aiGuardrails" ADD CONSTRAINT "aiGuardrails_providerId_aiProviders_providerId_fk" FOREIGN KEY ("providerId") REFERENCES "public"."aiProviders"("providerId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "aiGuardrails" ADD CONSTRAINT "aiGuardrails_modelId_aiModels_modelId_fk" FOREIGN KEY ("modelId") REFERENCES "public"."aiModels"("modelId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "aiGuardrails" ADD CONSTRAINT "aiGuardrails_resourceId_resources_resourceId_fk" FOREIGN KEY ("resourceId") REFERENCES "public"."resources"("resourceId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "aiGuardrails" ADD CONSTRAINT "aiGuardrails_siteResourceId_siteResources_siteResourceId_fk" FOREIGN KEY ("siteResourceId") REFERENCES "public"."siteResources"("siteResourceId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "aiGuardrails" ADD CONSTRAINT "aiGuardrails_roleId_roles_roleId_fk" FOREIGN KEY ("roleId") REFERENCES "public"."roles"("roleId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "aiGuardrails" ADD CONSTRAINT "aiGuardrails_virtualApiKeyId_virtualApiKeys_virtualApiKeyId_fk" FOREIGN KEY ("virtualApiKeyId") REFERENCES "public"."virtualApiKeys"("virtualApiKeyId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "roleAiAppLists" ADD CONSTRAINT "roleAiAppLists_roleId_roles_roleId_fk" FOREIGN KEY ("roleId") REFERENCES "public"."roles"("roleId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "roleAiAppLists" ADD CONSTRAINT "roleAiAppLists_aiAppListId_aiAppLists_aiAppListId_fk" FOREIGN KEY ("aiAppListId") REFERENCES "public"."aiAppLists"("aiAppListId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "roleAiGovernance" ADD CONSTRAINT "roleAiGovernance_roleId_roles_roleId_fk" FOREIGN KEY ("roleId") REFERENCES "public"."roles"("roleId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "roleAiGovernance" ADD CONSTRAINT "roleAiGovernance_orgId_orgs_orgId_fk" FOREIGN KEY ("orgId") REFERENCES "public"."orgs"("orgId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "sessionIdpTokens" ADD CONSTRAINT "sessionIdpTokens_sessionId_session_id_fk" FOREIGN KEY ("sessionId") REFERENCES "public"."session"("id") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "sessionIdpTokens" ADD CONSTRAINT "sessionIdpTokens_idpId_idp_idpId_fk" FOREIGN KEY ("idpId") REFERENCES "public"."idp"("idpId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "mcpOAuthAuthorizationRequests" ADD CONSTRAINT "mcpOAuthAuthorizationRequests_clientId_mcpOAuthClients_clientId_fk" FOREIGN KEY ("clientId") REFERENCES "public"."mcpOAuthClients"("clientId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "mcpOAuthGrants" ADD CONSTRAINT "mcpOAuthGrants_clientId_mcpOAuthClients_clientId_fk" FOREIGN KEY ("clientId") REFERENCES "public"."mcpOAuthClients"("clientId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "mcpOAuthGrants" ADD CONSTRAINT "mcpOAuthGrants_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "mcpOAuthCodes" ADD CONSTRAINT "mcpOAuthCodes_grantId_mcpOAuthGrants_grantId_fk" FOREIGN KEY ("grantId") REFERENCES "public"."mcpOAuthGrants"("grantId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "mcpOAuthTokens" ADD CONSTRAINT "mcpOAuthTokens_grantId_mcpOAuthGrants_grantId_fk" FOREIGN KEY ("grantId") REFERENCES "public"."mcpOAuthGrants"("grantId") ON DELETE cascade ON UPDATE no action;`
        );

        await db.execute(
            sql`CREATE INDEX "idx_aiGovernanceLog_timestamp" ON "aiGovernanceLog" USING btree ("timestamp");`
        );
        await db.execute(
            sql`CREATE INDEX "idx_aiGovernanceLog_org_timestamp" ON "aiGovernanceLog" USING btree ("orgId","timestamp");`
        );
        await db.execute(
            sql`CREATE INDEX "idx_aiAppLists_orgId" ON "aiAppLists" USING btree ("orgId");`
        );
        await db.execute(
            sql`CREATE INDEX "idx_aiAppLists_gateway" ON "aiAppLists" USING btree ("gatewaySiteResourceId");`
        );
        await db.execute(
            sql`CREATE INDEX "idx_aiGuardrails_orgId" ON "aiGuardrails" USING btree ("orgId");`
        );
        await db.execute(
            sql`CREATE INDEX "idx_roleAiAppLists_list" ON "roleAiAppLists" USING btree ("aiAppListId");`
        );
        await db.execute(
            sql`CREATE INDEX "idx_mcpOAuthGrants_userId" ON "mcpOAuthGrants" USING btree ("userId");`
        );
        await db.execute(
            sql`CREATE INDEX "idx_mcpOAuthTokens_grantId" ON "mcpOAuthTokens" USING btree ("grantId");`
        );
        // Postgres only. Some installs already added these by hand for slow
        // queries, so don't fail when they exist.
        await db.execute(
            sql`CREATE INDEX IF NOT EXISTS "idx_limits_orgid_featureid" ON "limits" USING btree ("orgId","featureId");`
        );
        await db.execute(
            sql`CREATE INDEX IF NOT EXISTS "idx_siteresources_networkid" ON "siteResources" USING btree ("networkId");`
        );
        await db.execute(
            sql`CREATE INDEX IF NOT EXISTS "idx_targets_siteid" ON "targets" USING btree ("siteId");`
        );
        await db.execute(
            sql`CREATE UNIQUE INDEX "idx_targets_resourceid_siteid_name" ON "targets" USING btree ("resourceId","siteId","name");`
        );

        // Roles of members the IdP doesn't manage were chosen by someone
        // (invite, admin, org creation), so they count as manual. Roles of
        // auto-managed members keep the default (synced by the IdP).
        await db.execute(sql`
            UPDATE "userOrgRoles" SET "manuallyAssigned" = true
            WHERE EXISTS (
                SELECT 1 FROM "userOrgs"
                WHERE "userOrgs"."userId" = "userOrgRoles"."userId"
                  AND "userOrgs"."orgId" = "userOrgRoles"."orgId"
                  AND ("userOrgs"."autoManaged" = false OR "userOrgs"."autoManaged" IS NULL)
            );
        `);

        await db.execute(sql`COMMIT`);
        console.log("Migrated database");
    } catch (e) {
        await db.execute(sql`ROLLBACK`);
        console.log("Unable to migrate database");
        console.log(e);
        throw e;
    }

    console.log(`${version} migration complete`);
}
