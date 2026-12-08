import { APP_PATH } from "@server/lib/consts";
import Database from "better-sqlite3";
import path from "path";
import {
    DUPLICATE_IDP_USERS_QUERY,
    duplicateIdpUsersError,
    type DuplicateIdpUserRow
} from "../duplicateIdpUsers";

const version = "1.28.0";

export default async function migration() {
    console.log(`Running setup script ${version}...`);

    const location = path.join(APP_PATH, "db", "db.sqlite");
    const db = new Database(location);

    // before any change: duplicate users need an admin to pick the account to keep
    const duplicateUsers = db
        .prepare(DUPLICATE_IDP_USERS_QUERY)
        .all() as DuplicateIdpUserRow[];
    if (duplicateUsers.length > 0) {
        // logged by the migration runner
        throw duplicateIdpUsersError(version, duplicateUsers);
    }

    try {
        db.transaction(() => {
            db.prepare(
                `ALTER TABLE 'userOrgs' RENAME COLUMN 'autoProvisioned' TO 'autoManaged';`
            ).run();

            db.prepare(
                `
                CREATE TABLE 'dnsBlockLists' (
                    'dnsBlockListId' integer PRIMARY KEY AUTOINCREMENT NOT NULL,
                    'orgId' text NOT NULL,
                    'name' text NOT NULL,
                    'description' text,
                    'domains' text DEFAULT '' NOT NULL,
                    'domainCount' integer DEFAULT 0 NOT NULL,
                    'showBlockPage' integer DEFAULT false NOT NULL,
                    'listType' text DEFAULT 'block' NOT NULL,
                    'sourceUrl' text,
                    'lastFetchedAt' integer,
                    'lastFetchError' text,
                    'etag' text,
                    'skippedLines' integer DEFAULT 0 NOT NULL,
                    'updatedAt' integer NOT NULL,
                    FOREIGN KEY ('orgId') REFERENCES 'orgs'('orgId') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_dnsBlockLists_orgId' ON 'dnsBlockLists' ('orgId');`
            ).run();

            db.prepare(
                `
                CREATE TABLE 'dnsBlockPageSettings' (
                    'orgId' text PRIMARY KEY NOT NULL,
                    'title' text,
                    'message' text,
                    'contact' text,
                    FOREIGN KEY ('orgId') REFERENCES 'orgs'('orgId') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();

            db.prepare(
                `
                CREATE TABLE 'dnsQueryLog' (
                    'id' integer PRIMARY KEY AUTOINCREMENT NOT NULL,
                    'orgId' text NOT NULL,
                    'clientId' integer,
                    'userId' text,
                    'domain' text NOT NULL,
                    'action' text NOT NULL,
                    'count' integer NOT NULL,
                    'timestamp' integer NOT NULL,
                    FOREIGN KEY ('orgId') REFERENCES 'orgs'('orgId') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_dnsQueryLog_timestamp' ON 'dnsQueryLog' ('timestamp');`
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_dnsQueryLog_org_timestamp' ON 'dnsQueryLog' ('orgId','timestamp');`
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_dnsQueryLog_org_domain' ON 'dnsQueryLog' ('orgId','domain');`
            ).run();

            db.prepare(
                `
                CREATE TABLE 'dnsQueryLogLists' (
                    'id' integer PRIMARY KEY AUTOINCREMENT NOT NULL,
                    'dnsQueryLogId' integer NOT NULL,
                    'orgId' text NOT NULL,
                    'listKey' text NOT NULL,
                    'timestamp' integer NOT NULL,
                    FOREIGN KEY ('dnsQueryLogId') REFERENCES 'dnsQueryLog'('id') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_dnsQueryLogLists_log' ON 'dnsQueryLogLists' ('dnsQueryLogId');`
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_dnsQueryLogLists_org_list_timestamp' ON 'dnsQueryLogLists' ('orgId','listKey','timestamp');`
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_dnsQueryLogLists_timestamp' ON 'dnsQueryLogLists' ('timestamp');`
            ).run();

            db.prepare(
                `
                CREATE TABLE 'roleDnsBlockLists' (
                    'roleId' integer NOT NULL,
                    'dnsBlockListId' integer NOT NULL,
                    PRIMARY KEY('roleId', 'dnsBlockListId'),
                    FOREIGN KEY ('roleId') REFERENCES 'roles'('roleId') ON UPDATE no action ON DELETE cascade,
                    FOREIGN KEY ('dnsBlockListId') REFERENCES 'dnsBlockLists'('dnsBlockListId') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_roleDnsBlockLists_list' ON 'roleDnsBlockLists' ('dnsBlockListId');`
            ).run();

            db.prepare(
                `
                CREATE TABLE 'idpTestLinks' (
                    'linkId' text PRIMARY KEY NOT NULL,
                    'secret' text NOT NULL,
                    'idpId' integer NOT NULL,
                    'orgId' text,
                    'createdBy' text,
                    'label' text,
                    'createdAt' integer NOT NULL,
                    'expiresAt' integer NOT NULL,
                    'completedAt' integer,
                    'result' text,
                    FOREIGN KEY ('idpId') REFERENCES 'idp'('idpId') ON UPDATE no action ON DELETE cascade,
                    FOREIGN KEY ('orgId') REFERENCES 'orgs'('orgId') ON UPDATE no action ON DELETE cascade,
                    FOREIGN KEY ('createdBy') REFERENCES 'user'('id') ON UPDATE no action ON DELETE set null
                );
                `
            ).run();

            db.prepare(
                `
                CREATE TABLE 'roleDnsBlocking' (
                    'roleId' integer PRIMARY KEY NOT NULL,
                    'orgId' text NOT NULL,
                    'enabled' integer DEFAULT false NOT NULL,
                    'categories' text DEFAULT '[]' NOT NULL,
                    FOREIGN KEY ('roleId') REFERENCES 'roles'('roleId') ON UPDATE no action ON DELETE cascade,
                    FOREIGN KEY ('orgId') REFERENCES 'orgs'('orgId') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();

            db.prepare(
                `
                CREATE TABLE 'userIdpClaims' (
                    'userId' text PRIMARY KEY NOT NULL,
                    'idpId' integer NOT NULL,
                    'claims' text NOT NULL,
                    'capturedAt' integer NOT NULL,
                    FOREIGN KEY ('userId') REFERENCES 'user'('id') ON UPDATE no action ON DELETE cascade,
                    FOREIGN KEY ('idpId') REFERENCES 'idp'('idpId') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();

            db.prepare(
                `ALTER TABLE 'eventStreamingCursors' ADD 'lastSentTimestamp' integer;`
            ).run();
            db.prepare(
                `ALTER TABLE 'eventStreamingDestinations' ADD 'sendDnsLogs' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'eventStreamingDestinations' ADD 'sendSshLogs' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'sshSessionLog' ADD 'endedLoggedAt' integer;`
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_ssh_session_log_org_ended_logged' ON 'sshSessionLog' ('orgId','endedLoggedAt');`
            ).run();

            db.prepare(
                `ALTER TABLE 'idp' ADD 'defaultCreateMissingRoles' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idp' ADD 'defaultSyncRoleMapping' text;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idp' ADD 'defaultSyncOrgMapping' text;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idp' ADD 'defaultSyncCreateMissingRoles' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idp' ADD 'defaultMappingsLinked' integer DEFAULT true NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idp' ADD 'storeLoginClaims' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idp' ADD 'allowManualProvisioning' integer DEFAULT true NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idp' ADD 'apiIntegrationEnabled' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idp' ADD 'directorySyncEnabled' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idp' ADD 'directorySyncDeletions' integer DEFAULT true NOT NULL;`
            ).run();
            db.prepare(`ALTER TABLE 'idp' ADD 'apiConfig' text;`).run();

            db.prepare(
                `ALTER TABLE 'idpOrg' ADD 'createMissingRoles' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idpOrg' ADD 'syncRoleMapping' text;`
            ).run();
            db.prepare(`ALTER TABLE 'idpOrg' ADD 'syncOrgMapping' text;`).run();
            db.prepare(
                `ALTER TABLE 'idpOrg' ADD 'syncCreateMissingRoles' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idpOrg' ADD 'mappingsLinked' integer DEFAULT true NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idpOrg' ADD 'directorySyncDeletions' integer DEFAULT true NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idpOrg' ADD 'lastSyncedAt' integer;`
            ).run();

            db.prepare(
                `ALTER TABLE 'orgs' ADD 'settingsLogRetentionDaysDns' integer DEFAULT 0 NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'siteResources' ADD 'cidrAlias' text;`
            ).run();

            db.prepare(
                `
                DELETE FROM "userOrgs"
                WHERE "rowid" IN (
                    SELECT "rowid" FROM (
                        SELECT "rowid",
                               row_number() OVER (
                                   PARTITION BY "userId", "orgId"
                                   ORDER BY "isOwner" DESC, coalesce("autoManaged", 0) ASC, "rowid"
                               ) AS "rn"
                        FROM "userOrgs"
                    )
                    WHERE "rn" > 1
                );
                `
            ).run();
            db.prepare(
                `CREATE UNIQUE INDEX 'idx_user_idpId_username' ON 'user' ('idpId','username');`
            ).run();
            db.prepare(
                `CREATE UNIQUE INDEX 'idx_userOrgs_userId_orgId' ON 'userOrgs' ('userId','orgId');`
            ).run();
            db.prepare(
                `ALTER TABLE 'olms' ADD 'jitModeDisabled' integer DEFAULT false NOT NULL;`
            ).run();
        })();

        console.log("Migrated database");
    } catch (e) {
        console.log("Failed to migrate db:", e);
        throw e;
    }

    console.log(`${version} migration complete`);
}
