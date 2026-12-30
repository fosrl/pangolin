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
                    'appId' text,
                    'resourceId' integer,
                    'siteResourceId' integer,
                    'virtualApiKeyId' text,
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
                CREATE TABLE 'aiGuardrails' (
                    'guardrailId' integer PRIMARY KEY AUTOINCREMENT NOT NULL,
                    'orgId' text NOT NULL,
                    'providerId' integer,
                    'modelId' integer,
                    'resourceId' integer,
                    'siteResourceId' integer,
                    'roleId' integer,
                    'virtualApiKeyId' text,
                    'secretsEnabled' integer DEFAULT false NOT NULL,
                    'secretsAction' text DEFAULT 'block' NOT NULL,
                    'piiDetectors' text DEFAULT '[]' NOT NULL,
                    'regexRules' text DEFAULT '[]' NOT NULL,
                    'enabled' integer DEFAULT true NOT NULL,
                    'createdAt' integer NOT NULL,
                    'updatedAt' integer NOT NULL,
                    FOREIGN KEY ('orgId') REFERENCES 'orgs'('orgId') ON UPDATE no action ON DELETE cascade,
                    FOREIGN KEY ('providerId') REFERENCES 'aiProviders'('providerId') ON UPDATE no action ON DELETE cascade,
                    FOREIGN KEY ('modelId') REFERENCES 'aiModels'('modelId') ON UPDATE no action ON DELETE cascade,
                    FOREIGN KEY ('resourceId') REFERENCES 'resources'('resourceId') ON UPDATE no action ON DELETE cascade,
                    FOREIGN KEY ('siteResourceId') REFERENCES 'siteResources'('siteResourceId') ON UPDATE no action ON DELETE cascade,
                    FOREIGN KEY ('roleId') REFERENCES 'roles'('roleId') ON UPDATE no action ON DELETE cascade,
                    FOREIGN KEY ('virtualApiKeyId') REFERENCES 'virtualApiKeys'('virtualApiKeyId') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_aiGuardrails_orgId' ON 'aiGuardrails' ('orgId');`
            ).run();
            db.prepare(
                `CREATE UNIQUE INDEX 'ai_guardrail_provider_uniq' ON 'aiGuardrails' ('providerId');`
            ).run();
            db.prepare(
                `CREATE UNIQUE INDEX 'ai_guardrail_model_uniq' ON 'aiGuardrails' ('modelId');`
            ).run();
            db.prepare(
                `CREATE UNIQUE INDEX 'ai_guardrail_resource_uniq' ON 'aiGuardrails' ('resourceId');`
            ).run();
            db.prepare(
                `CREATE UNIQUE INDEX 'ai_guardrail_site_resource_uniq' ON 'aiGuardrails' ('siteResourceId');`
            ).run();
            db.prepare(
                `CREATE UNIQUE INDEX 'ai_guardrail_role_uniq' ON 'aiGuardrails' ('roleId');`
            ).run();
            db.prepare(
                `CREATE UNIQUE INDEX 'ai_guardrail_virtual_api_key_uniq' ON 'aiGuardrails' ('virtualApiKeyId');`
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
                `
                CREATE TABLE 'mcpOAuthClients' (
                    'clientId' text PRIMARY KEY NOT NULL,
                    'clientName' text,
                    'metadata' text NOT NULL,
                    'createdAt' integer NOT NULL
                );
                `
            ).run();

            db.prepare(
                `
                CREATE TABLE 'mcpOAuthAuthorizationRequests' (
                    'requestId' text PRIMARY KEY NOT NULL,
                    'clientId' text NOT NULL,
                    'redirectUri' text NOT NULL,
                    'codeChallenge' text NOT NULL,
                    'state' text,
                    'scope' text,
                    'resource' text,
                    'expiresAt' integer NOT NULL,
                    FOREIGN KEY ('clientId') REFERENCES 'mcpOAuthClients'('clientId') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();

            db.prepare(
                `
                CREATE TABLE 'mcpOAuthGrants' (
                    'grantId' text PRIMARY KEY NOT NULL,
                    'clientId' text NOT NULL,
                    'userId' text NOT NULL,
                    'readOnly' integer DEFAULT false NOT NULL,
                    'serverAdmin' integer DEFAULT false NOT NULL,
                    'resource' text,
                    'createdAt' integer NOT NULL,
                    'lastUsedAt' integer,
                    'signedInAt' integer,
                    FOREIGN KEY ('clientId') REFERENCES 'mcpOAuthClients'('clientId') ON UPDATE no action ON DELETE cascade,
                    FOREIGN KEY ('userId') REFERENCES 'user'('id') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_mcpOAuthGrants_userId' ON 'mcpOAuthGrants' ('userId');`
            ).run();

            db.prepare(
                `
                CREATE TABLE 'mcpOAuthCodes' (
                    'codeHash' text PRIMARY KEY NOT NULL,
                    'grantId' text NOT NULL,
                    'redirectUri' text NOT NULL,
                    'codeChallenge' text NOT NULL,
                    'expiresAt' integer NOT NULL,
                    FOREIGN KEY ('grantId') REFERENCES 'mcpOAuthGrants'('grantId') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();

            db.prepare(
                `
                CREATE TABLE 'mcpOAuthTokens' (
                    'tokenHash' text PRIMARY KEY NOT NULL,
                    'grantId' text NOT NULL,
                    'type' text NOT NULL,
                    'expiresAt' integer NOT NULL,
                    'usedAt' integer,
                    FOREIGN KEY ('grantId') REFERENCES 'mcpOAuthGrants'('grantId') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_mcpOAuthTokens_grantId' ON 'mcpOAuthTokens' ('grantId');`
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
            db.prepare(`ALTER TABLE 'sites' ADD 'bandwidthLimit' text;`).run();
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
