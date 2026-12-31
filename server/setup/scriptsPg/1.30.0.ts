import { db } from "@server/db/pg/driver";
import { configFilePath1, configFilePath2 } from "@server/lib/consts";
import {
    normalizeOverlayPrefix,
    parseOverlayPrefix
} from "@server/lib/overlayIpv6";
import { sql } from "drizzle-orm";
import fs from "fs";
import * as yaml from "js-yaml";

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

    try {
        const ipv6Prefix = getIpv6Prefix();

        await db.transaction(async (tx) => {
            await tx.execute(sql`
                CREATE TABLE "devicePostureProfiles" (
                    "orgId" varchar(255) NOT NULL,
                    "platform" varchar(16) NOT NULL,
                    "minOsVersion" varchar(64),
                    "requirements" text DEFAULT '[]' NOT NULL,
                    CONSTRAINT "devicePostureProfiles_orgId_platform_pk" PRIMARY KEY("orgId","platform")
                );
            `);

            await tx.execute(sql`
                CREATE TABLE "mfaChallenges" (
                    "challengeId" varchar PRIMARY KEY NOT NULL,
                    "userId" varchar NOT NULL,
                    "purpose" varchar NOT NULL,
                    "firstFactor" varchar NOT NULL,
                    "webauthnChallenge" varchar,
                    "attempts" integer DEFAULT 0 NOT NULL,
                    "expiresAt" bigint NOT NULL
                );
            `);

            await tx.execute(
                sql`ALTER TABLE "orgs" ADD COLUMN "ipv6Prefix" varchar;`
            );
            await tx.execute(
                sql`ALTER TABLE "orgs" ADD COLUMN "requireDevicePosture" boolean DEFAULT false NOT NULL;`
            );
            await tx.execute(
                sql`ALTER TABLE "session" ADD COLUMN "mfaMethod" varchar;`
            );
            await tx.execute(
                sql`ALTER TABLE "user" ADD COLUMN "securityKeyMfaEnabled" boolean DEFAULT false NOT NULL;`
            );

            await tx.execute(
                sql`ALTER TABLE "devicePostureProfiles" ADD CONSTRAINT "devicePostureProfiles_orgId_orgs_orgId_fk" FOREIGN KEY ("orgId") REFERENCES "public"."orgs"("orgId") ON DELETE cascade ON UPDATE no action;`
            );
            await tx.execute(
                sql`ALTER TABLE "mfaChallenges" ADD CONSTRAINT "mfaChallenges_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;`
            );
            await tx.execute(
                sql`CREATE INDEX "idx_mfaChallenges_userId" ON "mfaChallenges" USING btree ("userId");`
            );

            // Without a prefix existing orgs would stay IPv4-only.
            await tx.execute(
                sql`UPDATE "orgs" SET "ipv6Prefix" = ${ipv6Prefix};`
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
