import { APP_PATH } from "@server/lib/consts";
import Database from "better-sqlite3";
import path from "path";

const version = "1.29.1";

type ColumnInfo = { name: string; notnull: number };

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

    const location = path.join(APP_PATH, "db", "db.sqlite");
    const db = new Database(location);

    const getColumns = (table: string) =>
        db.prepare(`PRAGMA table_info('${table}');`).all() as ColumnInfo[];

    try {
        db.transaction(() => {
            if (!getColumns("sites").some((c) => c.name === "bandwidthLimit")) {
                db.prepare(
                    `ALTER TABLE 'sites' ADD 'bandwidthLimit' text;`
                ).run();
            }

            const appListColumns = getColumns("aiAppLists").map((c) => c.name);
            for (const column of [
                "secretsEnabled",
                "secretsAction",
                "piiDetectors",
                "regexRules"
            ]) {
                if (appListColumns.includes(column)) {
                    db.prepare(
                        `ALTER TABLE 'aiAppLists' DROP COLUMN '${column}';`
                    ).run();
                }
            }

            // appId became nullable and three columns were added. SQLite can't
            // drop NOT NULL from a column, so rebuild the table.
            const logColumns = getColumns("aiGovernanceLog");
            const logColumnNames = logColumns.map((c) => c.name);
            const logIsCurrent =
                logColumns.some((c) => c.name === "appId" && !c.notnull) &&
                ["resourceId", "siteResourceId", "virtualApiKeyId"].every(
                    (name) => logColumnNames.includes(name)
                );
            if (!logIsCurrent) {
                db.prepare(
                    `
                    CREATE TABLE 'aiGovernanceLog_new' (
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

                const copied = getColumns("aiGovernanceLog_new")
                    .filter((c) => logColumnNames.includes(c.name))
                    .map((c) => `"${c.name}"`)
                    .join(", ");
                db.prepare(
                    `INSERT INTO "aiGovernanceLog_new" (${copied}) SELECT ${copied} FROM "aiGovernanceLog";`
                ).run();
                db.prepare(`DROP TABLE 'aiGovernanceLog';`).run();
                db.prepare(
                    `ALTER TABLE 'aiGovernanceLog_new' RENAME TO 'aiGovernanceLog';`
                ).run();
            }

            db.prepare(
                `CREATE INDEX IF NOT EXISTS 'idx_aiGovernanceLog_timestamp' ON 'aiGovernanceLog' ('timestamp');`
            ).run();
            db.prepare(
                `CREATE INDEX IF NOT EXISTS 'idx_aiGovernanceLog_org_timestamp' ON 'aiGovernanceLog' ('orgId','timestamp');`
            ).run();

            db.prepare(
                `
                CREATE TABLE IF NOT EXISTS 'aiGuardrails' (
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
                `CREATE INDEX IF NOT EXISTS 'idx_aiGuardrails_orgId' ON 'aiGuardrails' ('orgId');`
            ).run();
            db.prepare(
                `CREATE UNIQUE INDEX IF NOT EXISTS 'ai_guardrail_provider_uniq' ON 'aiGuardrails' ('providerId');`
            ).run();
            db.prepare(
                `CREATE UNIQUE INDEX IF NOT EXISTS 'ai_guardrail_model_uniq' ON 'aiGuardrails' ('modelId');`
            ).run();
            db.prepare(
                `CREATE UNIQUE INDEX IF NOT EXISTS 'ai_guardrail_resource_uniq' ON 'aiGuardrails' ('resourceId');`
            ).run();
            db.prepare(
                `CREATE UNIQUE INDEX IF NOT EXISTS 'ai_guardrail_site_resource_uniq' ON 'aiGuardrails' ('siteResourceId');`
            ).run();
            db.prepare(
                `CREATE UNIQUE INDEX IF NOT EXISTS 'ai_guardrail_role_uniq' ON 'aiGuardrails' ('roleId');`
            ).run();
            db.prepare(
                `CREATE UNIQUE INDEX IF NOT EXISTS 'ai_guardrail_virtual_api_key_uniq' ON 'aiGuardrails' ('virtualApiKeyId');`
            ).run();

            db.prepare(
                `
                CREATE TABLE IF NOT EXISTS 'mcpOAuthClients' (
                    'clientId' text PRIMARY KEY NOT NULL,
                    'clientName' text,
                    'metadata' text NOT NULL,
                    'createdAt' integer NOT NULL
                );
                `
            ).run();

            db.prepare(
                `
                CREATE TABLE IF NOT EXISTS 'mcpOAuthAuthorizationRequests' (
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
                CREATE TABLE IF NOT EXISTS 'mcpOAuthGrants' (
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
                `CREATE INDEX IF NOT EXISTS 'idx_mcpOAuthGrants_userId' ON 'mcpOAuthGrants' ('userId');`
            ).run();

            db.prepare(
                `
                CREATE TABLE IF NOT EXISTS 'mcpOAuthCodes' (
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
                CREATE TABLE IF NOT EXISTS 'mcpOAuthTokens' (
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
                `CREATE INDEX IF NOT EXISTS 'idx_mcpOAuthTokens_grantId' ON 'mcpOAuthTokens' ('grantId');`
            ).run();

            if (
                !getColumns("eventStreamingDestinations").some(
                    (c) => c.name === "sendAiGovernanceLogs"
                )
            ) {
                db.prepare(
                    `ALTER TABLE 'eventStreamingDestinations' ADD 'sendAiGovernanceLogs' integer DEFAULT false NOT NULL;`
                ).run();
            }

            // Local sites have no tunnel, so nothing ever sets them online.
            // Sites created before 1.9.0 can still be stored as offline.
            db.prepare(
                `UPDATE "sites" SET "online" = 1 WHERE "type" = 'local' AND "online" = 0;`
            ).run();
        })();

        console.log("Migrated database");
    } catch (e) {
        console.log("Failed to migrate db:", e);
        throw e;
    }

    console.log(`${version} migration complete`);
}
