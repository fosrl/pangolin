import { APP_PATH } from "@server/lib/consts";
import Database from "better-sqlite3";
import path from "path";

const version = "1.29.0";

export default async function migration() {
    console.log(`Running setup script ${version}...`);

    const location = path.join(APP_PATH, "db", "db.sqlite");
    const db = new Database(location);

    try {
        db.transaction(() => {
            db.prepare(
                `
                CREATE TABLE 'aiGovernanceLog' (
                    'id' integer PRIMARY KEY AUTOINCREMENT NOT NULL,
                    'orgId' text NOT NULL,
                    'clientId' integer,
                    'userId' text,
                    'appId' text NOT NULL,
                    'action' text NOT NULL,
                    'rules' text,
                    'host' text,
                    'count' integer NOT NULL,
                    'timestamp' integer NOT NULL,
                    FOREIGN KEY ('orgId') REFERENCES 'orgs'('orgId') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_aiGovernanceLog_timestamp' ON 'aiGovernanceLog' ('timestamp');`
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_aiGovernanceLog_org_timestamp' ON 'aiGovernanceLog' ('orgId','timestamp');`
            ).run();

            db.prepare(
                `
                CREATE TABLE 'aiAppLists' (
                    'aiAppListId' integer PRIMARY KEY AUTOINCREMENT NOT NULL,
                    'orgId' text NOT NULL,
                    'name' text NOT NULL,
                    'description' text,
                    'mode' text NOT NULL,
                    'apps' text DEFAULT '[]' NOT NULL,
                    'secretsEnabled' integer DEFAULT false NOT NULL,
                    'secretsAction' text DEFAULT 'block' NOT NULL,
                    'piiDetectors' text DEFAULT '[]' NOT NULL,
                    'regexRules' text DEFAULT '[]' NOT NULL,
                    'routing' text DEFAULT 'device' NOT NULL,
                    'gatewaySiteResourceId' integer,
                    'updatedAt' integer NOT NULL,
                    FOREIGN KEY ('orgId') REFERENCES 'orgs'('orgId') ON UPDATE no action ON DELETE cascade,
                    FOREIGN KEY ('gatewaySiteResourceId') REFERENCES 'siteResources'('siteResourceId') ON UPDATE no action ON DELETE set null
                );
                `
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_aiAppLists_orgId' ON 'aiAppLists' ('orgId');`
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_aiAppLists_gateway' ON 'aiAppLists' ('gatewaySiteResourceId');`
            ).run();

            db.prepare(
                `
                CREATE TABLE 'roleAiAppLists' (
                    'roleId' integer NOT NULL,
                    'aiAppListId' integer NOT NULL,
                    PRIMARY KEY('roleId', 'aiAppListId'),
                    FOREIGN KEY ('roleId') REFERENCES 'roles'('roleId') ON UPDATE no action ON DELETE cascade,
                    FOREIGN KEY ('aiAppListId') REFERENCES 'aiAppLists'('aiAppListId') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_roleAiAppLists_list' ON 'roleAiAppLists' ('aiAppListId');`
            ).run();

            db.prepare(
                `
                CREATE TABLE 'roleAiGovernance' (
                    'roleId' integer PRIMARY KEY NOT NULL,
                    'orgId' text NOT NULL,
                    'enabled' integer DEFAULT false NOT NULL,
                    'requireApproval' integer DEFAULT false NOT NULL,
                    FOREIGN KEY ('roleId') REFERENCES 'roles'('roleId') ON UPDATE no action ON DELETE cascade,
                    FOREIGN KEY ('orgId') REFERENCES 'orgs'('orgId') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();

            db.prepare(
                `
                CREATE TABLE 'sessionIdpTokens' (
                    'sessionId' text PRIMARY KEY NOT NULL,
                    'idpId' integer NOT NULL,
                    'idToken' text NOT NULL,
                    FOREIGN KEY ('sessionId') REFERENCES 'session'('id') ON UPDATE no action ON DELETE cascade,
                    FOREIGN KEY ('idpId') REFERENCES 'idp'('idpId') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();

            db.prepare(
                `ALTER TABLE 'aiSessionLog' ADD 'upstreamCapability' text;`
            ).run();
            db.prepare(`ALTER TABLE 'approvals' ADD 'aiAppId' text;`).run();
            db.prepare(
                `ALTER TABLE 'loginPageBranding' ADD 'enabled' integer DEFAULT true NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'aiModels' ADD 'upstreamModelKey' text;`
            ).run();
            db.prepare(
                `ALTER TABLE 'aiModels' ADD 'defaultMaxTokens' integer;`
            ).run();
            db.prepare(
                `ALTER TABLE 'aiProviders' ADD 'dropUnsupportedParams' integer DEFAULT true NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'exitNodes' ADD 'fixed' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'hostMeta' ADD 'lastStartupTelemetryAt' integer;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idpOidcConfig' ADD 'rpLogoutEnabled' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idpOidcConfig' ADD 'endSessionUrl' text;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idpOrg' ADD 'lastSyncUsersUnreadable' integer;`
            ).run();
            db.prepare(
                `ALTER TABLE 'idpOrg' ADD 'lastSyncUsersUnidentified' integer;`
            ).run();
            db.prepare(
                `ALTER TABLE 'olms' ADD 'blocked' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'orgs' ADD 'settingsLogRetentionDaysAiGovernance' integer DEFAULT 0 NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'orgs' ADD 'approvalEmailsEnabled' integer DEFAULT true NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'orgs' ADD 'requestLogsRateLimitedAt' integer;`
            ).run();
            db.prepare(
                `ALTER TABLE 'orgs' ADD 'connectionLogsRateLimitedAt' integer;`
            ).run();
            db.prepare(
                `ALTER TABLE 'orgs' ADD 'dnsLogsRateLimitedAt' integer;`
            ).run();
            db.prepare(
                `ALTER TABLE 'resources' ADD 'allowAiTranslation' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'resources' ADD 'requestLogging' integer DEFAULT true NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'siteResources' ADD 'jit' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'siteResources' ADD 'allowAiTranslation' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'sites' ADD 'requireFixedExitNode' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(`ALTER TABLE 'targets' ADD 'name' text;`).run();
            db.prepare(
                `CREATE UNIQUE INDEX 'idx_targets_resourceid_siteid_name' ON 'targets' ('resourceId','siteId','name');`
            ).run();
            db.prepare(
                `ALTER TABLE 'userOrgRoles' ADD 'manuallyAssigned' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(
                `ALTER TABLE 'userOrgs' ADD 'allowManualRoles' integer DEFAULT false NOT NULL;`
            ).run();

            // Roles of members the IdP doesn't manage were chosen by someone
            // (invite, admin, org creation), so they count as manual. Roles of
            // auto-managed members keep the default (synced by the IdP).
            db.prepare(
                `
                UPDATE "userOrgRoles" SET "manuallyAssigned" = 1
                WHERE EXISTS (
                    SELECT 1 FROM "userOrgs"
                    WHERE "userOrgs"."userId" = "userOrgRoles"."userId"
                      AND "userOrgs"."orgId" = "userOrgRoles"."orgId"
                      AND ("userOrgs"."autoManaged" = 0 OR "userOrgs"."autoManaged" IS NULL)
                );
                `
            ).run();
        })();

        console.log("Migrated database");
    } catch (e) {
        console.log("Failed to migrate db:", e);
        throw e;
    }

    console.log(`${version} migration complete`);
}
