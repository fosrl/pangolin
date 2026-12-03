import { db } from "@server/db/pg/driver";
import { sql } from "drizzle-orm";

const version = "1.28.0";

export default async function migration() {
    console.log(`Running setup script ${version}...`);

    try {
        await db.execute(sql`BEGIN`);

        await db.execute(sql`
            CREATE TABLE "dnsBlockLists" (
                "dnsBlockListId" serial PRIMARY KEY NOT NULL,
                "orgId" varchar(255) NOT NULL,
                "name" varchar(255) NOT NULL,
                "description" varchar(1000),
                "domains" text DEFAULT '' NOT NULL,
                "domainCount" integer DEFAULT 0 NOT NULL,
                "showBlockPage" boolean DEFAULT false NOT NULL,
                "listType" varchar(16) DEFAULT 'block' NOT NULL,
                "sourceUrl" varchar(2048),
                "lastFetchedAt" bigint,
                "lastFetchError" varchar(1000),
                "etag" varchar(255),
                "skippedLines" integer DEFAULT 0 NOT NULL,
                "updatedAt" bigint NOT NULL
            );
        `);

        await db.execute(sql`
            CREATE TABLE "dnsBlockPageSettings" (
                "orgId" varchar(255) PRIMARY KEY NOT NULL,
                "title" varchar(255),
                "message" varchar(2000),
                "contact" varchar(1000)
            );
        `);

        await db.execute(sql`
            CREATE TABLE "dnsQueryLog" (
                "id" serial PRIMARY KEY NOT NULL,
                "orgId" varchar(255) NOT NULL,
                "clientId" integer,
                "userId" varchar(255),
                "domain" varchar(255) NOT NULL,
                "action" varchar(16) NOT NULL,
                "count" integer NOT NULL,
                "timestamp" bigint NOT NULL
            );
        `);

        await db.execute(sql`
            CREATE TABLE "dnsQueryLogLists" (
                "id" serial PRIMARY KEY NOT NULL,
                "dnsQueryLogId" integer NOT NULL,
                "orgId" varchar(255) NOT NULL,
                "listKey" varchar(64) NOT NULL,
                "timestamp" bigint NOT NULL
            );
        `);

        await db.execute(sql`
            CREATE TABLE "roleDnsBlockLists" (
                "roleId" integer NOT NULL,
                "dnsBlockListId" integer NOT NULL,
                CONSTRAINT "roleDnsBlockLists_roleId_dnsBlockListId_pk" PRIMARY KEY("roleId","dnsBlockListId")
            );
        `);

        await db.execute(sql`
            CREATE TABLE "idpTestLinks" (
                "linkId" varchar PRIMARY KEY NOT NULL,
                "secret" text NOT NULL,
                "idpId" integer NOT NULL,
                "orgId" varchar,
                "createdBy" varchar,
                "label" varchar,
                "createdAt" bigint NOT NULL,
                "expiresAt" bigint NOT NULL,
                "completedAt" bigint,
                "result" text
            );
        `);

        await db.execute(sql`
            CREATE TABLE "roleDnsBlocking" (
                "roleId" integer PRIMARY KEY NOT NULL,
                "orgId" varchar(255) NOT NULL,
                "enabled" boolean DEFAULT false NOT NULL,
                "categories" text DEFAULT '[]' NOT NULL
            );
        `);

        await db.execute(sql`
            CREATE TABLE "userIdpClaims" (
                "userId" varchar PRIMARY KEY NOT NULL,
                "idpId" integer NOT NULL,
                "claims" text NOT NULL,
                "capturedAt" bigint NOT NULL
            );
        `);

        await db.execute(
            sql`ALTER TABLE "userOrgs" RENAME COLUMN "autoProvisioned" TO "autoManaged";`
        );
        await db.execute(
            sql`ALTER TABLE "eventStreamingCursors" ADD COLUMN "lastSentTimestamp" bigint;`
        );
        await db.execute(
            sql`ALTER TABLE "eventStreamingDestinations" ADD COLUMN "sendDnsLogs" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "eventStreamingDestinations" ADD COLUMN "sendSshLogs" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "sshSessionLog" ADD COLUMN "endedLoggedAt" bigint;`
        );
        await db.execute(
            sql`ALTER TABLE "idp" ADD COLUMN "defaultCreateMissingRoles" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "idp" ADD COLUMN "defaultSyncRoleMapping" varchar;`
        );
        await db.execute(
            sql`ALTER TABLE "idp" ADD COLUMN "defaultSyncOrgMapping" varchar;`
        );
        await db.execute(
            sql`ALTER TABLE "idp" ADD COLUMN "defaultSyncCreateMissingRoles" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "idp" ADD COLUMN "defaultMappingsLinked" boolean DEFAULT true NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "idp" ADD COLUMN "storeLoginClaims" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "idp" ADD COLUMN "allowManualProvisioning" boolean DEFAULT true NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "idp" ADD COLUMN "apiIntegrationEnabled" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "idp" ADD COLUMN "directorySyncEnabled" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "idp" ADD COLUMN "directorySyncDeletions" boolean DEFAULT true NOT NULL;`
        );
        await db.execute(sql`ALTER TABLE "idp" ADD COLUMN "apiConfig" text;`);
        await db.execute(
            sql`ALTER TABLE "idpOrg" ADD COLUMN "createMissingRoles" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "idpOrg" ADD COLUMN "syncRoleMapping" varchar;`
        );
        await db.execute(
            sql`ALTER TABLE "idpOrg" ADD COLUMN "syncOrgMapping" varchar;`
        );
        await db.execute(
            sql`ALTER TABLE "idpOrg" ADD COLUMN "syncCreateMissingRoles" boolean DEFAULT false NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "idpOrg" ADD COLUMN "mappingsLinked" boolean DEFAULT true NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "idpOrg" ADD COLUMN "directorySyncDeletions" boolean DEFAULT true NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "idpOrg" ADD COLUMN "lastSyncedAt" bigint;`
        );
        await db.execute(
            sql`ALTER TABLE "orgs" ADD COLUMN "settingsLogRetentionDaysDns" integer DEFAULT 0 NOT NULL;`
        );
        await db.execute(
            sql`ALTER TABLE "siteResources" ADD COLUMN "cidrAlias" varchar;`
        );

        await db.execute(
            sql`ALTER TABLE "dnsBlockLists" ADD CONSTRAINT "dnsBlockLists_orgId_orgs_orgId_fk" FOREIGN KEY ("orgId") REFERENCES "public"."orgs"("orgId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "dnsBlockPageSettings" ADD CONSTRAINT "dnsBlockPageSettings_orgId_orgs_orgId_fk" FOREIGN KEY ("orgId") REFERENCES "public"."orgs"("orgId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "dnsQueryLog" ADD CONSTRAINT "dnsQueryLog_orgId_orgs_orgId_fk" FOREIGN KEY ("orgId") REFERENCES "public"."orgs"("orgId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "dnsQueryLogLists" ADD CONSTRAINT "dnsQueryLogLists_dnsQueryLogId_dnsQueryLog_id_fk" FOREIGN KEY ("dnsQueryLogId") REFERENCES "public"."dnsQueryLog"("id") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "roleDnsBlockLists" ADD CONSTRAINT "roleDnsBlockLists_roleId_roles_roleId_fk" FOREIGN KEY ("roleId") REFERENCES "public"."roles"("roleId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "roleDnsBlockLists" ADD CONSTRAINT "roleDnsBlockLists_dnsBlockListId_dnsBlockLists_dnsBlockListId_fk" FOREIGN KEY ("dnsBlockListId") REFERENCES "public"."dnsBlockLists"("dnsBlockListId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "idpTestLinks" ADD CONSTRAINT "idpTestLinks_idpId_idp_idpId_fk" FOREIGN KEY ("idpId") REFERENCES "public"."idp"("idpId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "idpTestLinks" ADD CONSTRAINT "idpTestLinks_orgId_orgs_orgId_fk" FOREIGN KEY ("orgId") REFERENCES "public"."orgs"("orgId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "idpTestLinks" ADD CONSTRAINT "idpTestLinks_createdBy_user_id_fk" FOREIGN KEY ("createdBy") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "roleDnsBlocking" ADD CONSTRAINT "roleDnsBlocking_roleId_roles_roleId_fk" FOREIGN KEY ("roleId") REFERENCES "public"."roles"("roleId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "roleDnsBlocking" ADD CONSTRAINT "roleDnsBlocking_orgId_orgs_orgId_fk" FOREIGN KEY ("orgId") REFERENCES "public"."orgs"("orgId") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "userIdpClaims" ADD CONSTRAINT "userIdpClaims_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;`
        );
        await db.execute(
            sql`ALTER TABLE "userIdpClaims" ADD CONSTRAINT "userIdpClaims_idpId_idp_idpId_fk" FOREIGN KEY ("idpId") REFERENCES "public"."idp"("idpId") ON DELETE cascade ON UPDATE no action;`
        );

        await db.execute(
            sql`CREATE INDEX "idx_dnsBlockLists_orgId" ON "dnsBlockLists" USING btree ("orgId");`
        );
        await db.execute(
            sql`CREATE INDEX "idx_dnsQueryLog_timestamp" ON "dnsQueryLog" USING btree ("timestamp");`
        );
        await db.execute(
            sql`CREATE INDEX "idx_dnsQueryLog_org_timestamp" ON "dnsQueryLog" USING btree ("orgId","timestamp");`
        );
        await db.execute(
            sql`CREATE INDEX "idx_dnsQueryLog_org_domain" ON "dnsQueryLog" USING btree ("orgId","domain");`
        );
        await db.execute(
            sql`CREATE INDEX "idx_dnsQueryLogLists_log" ON "dnsQueryLogLists" USING btree ("dnsQueryLogId");`
        );
        await db.execute(
            sql`CREATE INDEX "idx_dnsQueryLogLists_org_list_timestamp" ON "dnsQueryLogLists" USING btree ("orgId","listKey","timestamp");`
        );
        await db.execute(
            sql`CREATE INDEX "idx_dnsQueryLogLists_timestamp" ON "dnsQueryLogLists" USING btree ("timestamp");`
        );
        await db.execute(
            sql`CREATE INDEX "idx_roleDnsBlockLists_list" ON "roleDnsBlockLists" USING btree ("dnsBlockListId");`
        );
        await db.execute(
            sql`CREATE INDEX "idx_ssh_session_log_org_ended_logged" ON "sshSessionLog" USING btree ("orgId","endedLoggedAt");`
        );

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
