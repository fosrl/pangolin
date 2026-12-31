import { APP_PATH, configFilePath1, configFilePath2 } from "@server/lib/consts";
import {
    normalizeOverlayPrefix,
    parseOverlayPrefix
} from "@server/lib/overlayIpv6";
import Database from "better-sqlite3";
import fs from "fs";
import * as yaml from "js-yaml";
import path from "path";

const version = "1.30.0";

const DEFAULT_IPV6_PREFIX = "fd50:616e:676f::/96";

type OrgsConfig = { orgs?: { ipv6_prefix?: unknown } } | undefined;

// The prefix new orgs get, in the same form createOrg stores it. Null when the
// config turns IPv6 over the tunnel off with an empty string.
function getIpv6Prefix(): string | null {
    const configPath = [configFilePath1, configFilePath2].find((p) =>
        fs.existsSync(p)
    );
    if (!configPath) {
        throw new Error(
            "Cannot set the IPv6 prefix of existing orgs: no config.yml or config.yaml found in the config directory."
        );
    }

    const config = yaml.load(fs.readFileSync(configPath, "utf8")) as OrgsConfig;
    const prefix = config?.orgs?.ipv6_prefix;
    if (prefix === undefined) {
        return DEFAULT_IPV6_PREFIX;
    }
    if (prefix === "") {
        return null;
    }
    // The prefix never changes once it is stored, so don't store a bad one.
    if (typeof prefix !== "string" || parseOverlayPrefix(prefix) === null) {
        throw new Error(
            "orgs.ipv6_prefix in the config must be an IPv6 /96 prefix, or an empty string to turn IPv6 over the tunnel off."
        );
    }
    return normalizeOverlayPrefix(prefix);
}

export default async function migration() {
    console.log(`Running setup script ${version}...`);

    const location = path.join(APP_PATH, "db", "db.sqlite");
    const db = new Database(location);

    try {
        const ipv6Prefix = getIpv6Prefix();

        db.transaction(() => {
            db.prepare(
                `
                CREATE TABLE 'devicePostureProfiles' (
                    'orgId' text NOT NULL,
                    'platform' text NOT NULL,
                    'minOsVersion' text,
                    'requirements' text DEFAULT '[]' NOT NULL,
                    PRIMARY KEY('orgId', 'platform'),
                    FOREIGN KEY ('orgId') REFERENCES 'orgs'('orgId') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();

            db.prepare(
                `
                CREATE TABLE 'mfaChallenges' (
                    'challengeId' text PRIMARY KEY NOT NULL,
                    'userId' text NOT NULL,
                    'purpose' text NOT NULL,
                    'firstFactor' text NOT NULL,
                    'webauthnChallenge' text,
                    'attempts' integer DEFAULT 0 NOT NULL,
                    'expiresAt' integer NOT NULL,
                    FOREIGN KEY ('userId') REFERENCES 'user'('id') ON UPDATE no action ON DELETE cascade
                );
                `
            ).run();
            db.prepare(
                `CREATE INDEX 'idx_mfaChallenges_userId' ON 'mfaChallenges' ('userId');`
            ).run();

            db.prepare(`ALTER TABLE 'orgs' ADD 'ipv6Prefix' text;`).run();
            db.prepare(
                `ALTER TABLE 'orgs' ADD 'requireDevicePosture' integer DEFAULT false NOT NULL;`
            ).run();
            db.prepare(`ALTER TABLE 'session' ADD 'mfaMethod' text;`).run();
            db.prepare(
                `ALTER TABLE 'user' ADD 'securityKeyMfaEnabled' integer DEFAULT false NOT NULL;`
            ).run();

            // Without a prefix existing orgs would stay IPv4-only.
            db.prepare(`UPDATE "orgs" SET "ipv6Prefix" = ?;`).run(ipv6Prefix);
        })();

        console.log("Migrated database");
    } catch (e) {
        console.log("Failed to migrate db:", e);
        throw e;
    }

    console.log(`${version} migration complete`);
}
