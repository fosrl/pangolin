import { db } from "@server/db/pg/driver";
import { sql } from "drizzle-orm";

const version = "1.28.4";

export default async function migration() {
    console.log(`Running setup script ${version}...`);

    try {
        await db.execute(sql`BEGIN`);

        await db.execute(
            sql`ALTER TABLE "idpOrg" ADD COLUMN "lastSyncUsersUnreadable" integer;`
        );
        await db.execute(
            sql`ALTER TABLE "idpOrg" ADD COLUMN "lastSyncUsersUnidentified" integer;`
        );
        await db.execute(sql`ALTER TABLE "targets" ADD COLUMN "name" varchar;`);
        await db.execute(
            sql`CREATE UNIQUE INDEX "idx_targets_resourceid_siteid_name" ON "targets" ("resourceId", "siteId", "name");`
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
