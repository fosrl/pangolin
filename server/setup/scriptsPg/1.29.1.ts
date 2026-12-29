import { db } from "@server/db/pg/driver";
import { sql } from "drizzle-orm";

const version = "1.29.1";

// 1.29.0-rc.0 was published as 1.29.0 and latest for a while. It recorded 1.29.0
// as run, so those installs skip everything added to the 1.29.0 script after the
// release candidate. This adds what they are missing. Every schema step checks
// first, so it changes nothing on a database that ran the final 1.29.0 script or
// was already repaired by hand.
//
// It also drops the guardrail columns the release candidate had on aiAppLists.
// Guardrails live in aiGuardrails now, and the old settings aren't carried over.
export default async function migration() {
    console.log(`Running setup script ${version}...`);

    try {
        await db.transaction(async (tx) => {
            await tx.execute(
                sql`ALTER TABLE "sites" ADD COLUMN IF NOT EXISTS "bandwidthLimit" varchar;`
            );
            await tx.execute(
                sql`ALTER TABLE "aiAppLists" DROP COLUMN IF EXISTS "secretsEnabled";`
            );
            await tx.execute(
                sql`ALTER TABLE "aiAppLists" DROP COLUMN IF EXISTS "secretsAction";`
            );
            await tx.execute(
                sql`ALTER TABLE "aiAppLists" DROP COLUMN IF EXISTS "piiDetectors";`
            );
            await tx.execute(
                sql`ALTER TABLE "aiAppLists" DROP COLUMN IF EXISTS "regexRules";`
            );
            await tx.execute(
                sql`ALTER TABLE "aiGovernanceLog" ALTER COLUMN "appId" DROP NOT NULL;`
            );
            await tx.execute(
                sql`ALTER TABLE "aiGovernanceLog" ADD COLUMN IF NOT EXISTS "resourceId" integer;`
            );
            await tx.execute(
                sql`ALTER TABLE "aiGovernanceLog" ADD COLUMN IF NOT EXISTS "siteResourceId" integer;`
            );
            await tx.execute(
                sql`ALTER TABLE "aiGovernanceLog" ADD COLUMN IF NOT EXISTS "virtualApiKeyId" varchar(255);`
            );

            await tx.execute(sql`
                CREATE TABLE IF NOT EXISTS "aiGuardrails" (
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
                    CONSTRAINT "ai_guardrail_virtual_api_key_uniq" UNIQUE("virtualApiKeyId"),
                    CONSTRAINT "aiGuardrails_orgId_orgs_orgId_fk" FOREIGN KEY ("orgId") REFERENCES "public"."orgs"("orgId") ON DELETE cascade ON UPDATE no action,
                    CONSTRAINT "aiGuardrails_providerId_aiProviders_providerId_fk" FOREIGN KEY ("providerId") REFERENCES "public"."aiProviders"("providerId") ON DELETE cascade ON UPDATE no action,
                    CONSTRAINT "aiGuardrails_modelId_aiModels_modelId_fk" FOREIGN KEY ("modelId") REFERENCES "public"."aiModels"("modelId") ON DELETE cascade ON UPDATE no action,
                    CONSTRAINT "aiGuardrails_resourceId_resources_resourceId_fk" FOREIGN KEY ("resourceId") REFERENCES "public"."resources"("resourceId") ON DELETE cascade ON UPDATE no action,
                    CONSTRAINT "aiGuardrails_siteResourceId_siteResources_siteResourceId_fk" FOREIGN KEY ("siteResourceId") REFERENCES "public"."siteResources"("siteResourceId") ON DELETE cascade ON UPDATE no action,
                    CONSTRAINT "aiGuardrails_roleId_roles_roleId_fk" FOREIGN KEY ("roleId") REFERENCES "public"."roles"("roleId") ON DELETE cascade ON UPDATE no action,
                    CONSTRAINT "aiGuardrails_virtualApiKeyId_virtualApiKeys_virtualApiKeyId_fk" FOREIGN KEY ("virtualApiKeyId") REFERENCES "public"."virtualApiKeys"("virtualApiKeyId") ON DELETE cascade ON UPDATE no action
                );
            `);

            await tx.execute(
                sql`CREATE INDEX IF NOT EXISTS "idx_aiGuardrails_orgId" ON "aiGuardrails" USING btree ("orgId");`
            );

            await tx.execute(sql`
                CREATE TABLE IF NOT EXISTS "mcpOAuthClients" (
                    "clientId" varchar PRIMARY KEY NOT NULL,
                    "clientName" text,
                    "metadata" text NOT NULL,
                    "createdAt" bigint NOT NULL
                );
            `);

            await tx.execute(sql`
                CREATE TABLE IF NOT EXISTS "mcpOAuthAuthorizationRequests" (
                    "requestId" varchar PRIMARY KEY NOT NULL,
                    "clientId" varchar NOT NULL,
                    "redirectUri" text NOT NULL,
                    "codeChallenge" text NOT NULL,
                    "state" text,
                    "scope" text,
                    "resource" text,
                    "expiresAt" bigint NOT NULL,
                    CONSTRAINT "mcpOAuthAuthorizationRequests_clientId_mcpOAuthClients_clientId_fk" FOREIGN KEY ("clientId") REFERENCES "public"."mcpOAuthClients"("clientId") ON DELETE cascade ON UPDATE no action
                );
            `);

            await tx.execute(sql`
                CREATE TABLE IF NOT EXISTS "mcpOAuthGrants" (
                    "grantId" varchar PRIMARY KEY NOT NULL,
                    "clientId" varchar NOT NULL,
                    "userId" varchar NOT NULL,
                    "readOnly" boolean DEFAULT false NOT NULL,
                    "serverAdmin" boolean DEFAULT false NOT NULL,
                    "resource" text,
                    "createdAt" bigint NOT NULL,
                    "lastUsedAt" bigint,
                    "signedInAt" bigint,
                    CONSTRAINT "mcpOAuthGrants_clientId_mcpOAuthClients_clientId_fk" FOREIGN KEY ("clientId") REFERENCES "public"."mcpOAuthClients"("clientId") ON DELETE cascade ON UPDATE no action,
                    CONSTRAINT "mcpOAuthGrants_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action
                );
            `);

            await tx.execute(
                sql`CREATE INDEX IF NOT EXISTS "idx_mcpOAuthGrants_userId" ON "mcpOAuthGrants" USING btree ("userId");`
            );

            await tx.execute(sql`
                CREATE TABLE IF NOT EXISTS "mcpOAuthCodes" (
                    "codeHash" varchar PRIMARY KEY NOT NULL,
                    "grantId" varchar NOT NULL,
                    "redirectUri" text NOT NULL,
                    "codeChallenge" text NOT NULL,
                    "expiresAt" bigint NOT NULL,
                    CONSTRAINT "mcpOAuthCodes_grantId_mcpOAuthGrants_grantId_fk" FOREIGN KEY ("grantId") REFERENCES "public"."mcpOAuthGrants"("grantId") ON DELETE cascade ON UPDATE no action
                );
            `);

            await tx.execute(sql`
                CREATE TABLE IF NOT EXISTS "mcpOAuthTokens" (
                    "tokenHash" varchar PRIMARY KEY NOT NULL,
                    "grantId" varchar NOT NULL,
                    "type" varchar NOT NULL,
                    "expiresAt" bigint NOT NULL,
                    "usedAt" bigint,
                    CONSTRAINT "mcpOAuthTokens_grantId_mcpOAuthGrants_grantId_fk" FOREIGN KEY ("grantId") REFERENCES "public"."mcpOAuthGrants"("grantId") ON DELETE cascade ON UPDATE no action
                );
            `);

            await tx.execute(
                sql`CREATE INDEX IF NOT EXISTS "idx_mcpOAuthTokens_grantId" ON "mcpOAuthTokens" USING btree ("grantId");`
            );

            await tx.execute(
                sql`ALTER TABLE "eventStreamingDestinations" ADD COLUMN IF NOT EXISTS "sendAiGovernanceLogs" boolean DEFAULT false NOT NULL;`
            );

            // Local sites have no tunnel, so nothing ever sets them online.
            // Sites created before 1.9.0 can still be stored as offline.
            await tx.execute(
                sql`UPDATE "sites" SET "online" = true WHERE "type" = 'local' AND "online" = false;`
            );
        });

        console.log("Migrated database");
    } catch (e) {
        console.log("Unable to migrate database");
        console.log(e);
        throw e;
    }

    console.log(`${version} migration complete`);
}
