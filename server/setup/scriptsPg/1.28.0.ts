import { db } from "@server/db/pg/driver";
import { sql } from "drizzle-orm";
import {
    DUPLICATE_IDP_USERS_QUERY,
    duplicateIdpUsersError,
    type DuplicateIdpUserRow
} from "../duplicateIdpUsers";

const version = "1.28.0";

export default async function migration() {
    console.log(`Running setup script ${version}...`);

    // before any change: duplicate users need an admin to pick the account to keep
    const duplicateUsers = (
        await db.execute(sql.raw(DUPLICATE_IDP_USERS_QUERY))
    ).rows as DuplicateIdpUserRow[];
    if (duplicateUsers.length > 0) {
        // logged by the migration runner
        throw duplicateIdpUsersError(version, duplicateUsers);
    }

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
                "id" bigserial PRIMARY KEY NOT NULL,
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
                "id" bigserial PRIMARY KEY NOT NULL,
                "dnsQueryLogId" bigint NOT NULL,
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
            sql`ALTER TABLE "olms" ADD COLUMN "jitModeDisabled" boolean DEFAULT false NOT NULL;`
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

        await db.execute(sql`
            DELETE FROM "userOrgs"
            WHERE "ctid" IN (
                SELECT "ctid" FROM (
                    SELECT "ctid",
                           row_number() OVER (
                               PARTITION BY "userId", "orgId"
                               ORDER BY "isOwner" DESC, coalesce("autoManaged", false) ASC
                           ) AS "rn"
                    FROM "userOrgs"
                ) "ranked"
                WHERE "rn" > 1
            );
        `);
        await db.execute(
            sql`CREATE UNIQUE INDEX "idx_user_idpId_username" ON "user" USING btree ("idpId","username");`
        );
        await db.execute(
            sql`CREATE UNIQUE INDEX "idx_userOrgs_userId_orgId" ON "userOrgs" USING btree ("userId","orgId");`
        );

        await db.execute(sql`COMMIT`);
        console.log("Migrated database");
    } catch (e) {
        await db.execute(sql`ROLLBACK`);
        console.log("Unable to migrate database");
        console.log(e);
        throw e;
    }

    await migrateRequestAuditLogIdToBigint();

    console.log(`${version} migration complete`);
}

// requestAuditLog.id moves from int4 to bigint (the SaaS table ran out of int4
// ids). Changing the type rewrites the table and its indexes, which on a large
// table takes minutes and about twice its size in free disk, so only do it here
// when the table is small. Larger installs get a warning and run it by hand
// (see migrationNotes/1.28.0.md). The column keeps working as int4 either way.
const REQUEST_AUDIT_LOG_AUTO_CONVERT_MAX_BYTES = 1024 * 1024 * 1024; // 1 GiB

async function migrateRequestAuditLogIdToBigint() {
    const info = await db.execute(sql`
        SELECT c.data_type AS "dataType",
               pg_total_relation_size(to_regclass('"requestAuditLog"')) AS "size",
               pg_get_serial_sequence('"requestAuditLog"', 'id') AS "seq"
        FROM information_schema.columns c
        WHERE c.table_schema = current_schema()
          AND c.table_name = 'requestAuditLog'
          AND c.column_name = 'id'
    `);
    const row = info.rows[0] as
        | { dataType: string; size: string | null; seq: string | null }
        | undefined;

    // Table missing (logs live in another database) or already converted
    if (!row || row.dataType !== "integer") {
        return;
    }

    const size = Number(row.size ?? 0);
    const sizeMb = Math.round(size / (1024 * 1024));

    if (size > REQUEST_AUDIT_LOG_AUTO_CONVERT_MAX_BYTES) {
        console.warn(
            `requestAuditLog is ${sizeMb} MB, so its id column was left as integer. ` +
                `Pangolin works normally like this. To convert it to bigint, follow the ` +
                `${version} migration notes during a maintenance window.`
        );
        return;
    }

    console.log(`Converting requestAuditLog.id to bigint (${sizeMb} MB)...`);
    try {
        await db.execute(sql`BEGIN`);
        await db.execute(
            sql`ALTER TABLE "requestAuditLog" ALTER COLUMN "id" SET DATA TYPE bigint;`
        );
        if (row.seq) {
            // pg_get_serial_sequence returns an already quoted name
            await db.execute(sql.raw(`ALTER SEQUENCE ${row.seq} AS bigint;`));
        }
        await db.execute(sql`COMMIT`);
        console.log("Converted requestAuditLog.id to bigint");
    } catch (e) {
        await db.execute(sql`ROLLBACK`);
        // Not required for this version to run, so don't block startup
        console.warn(
            "Unable to convert requestAuditLog.id to bigint; leaving it as integer. " +
                `See the ${version} migration notes to run it by hand.`
        );
        console.warn(e);
    }
}
