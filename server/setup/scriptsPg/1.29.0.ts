import { db } from "@server/db/pg/driver";
import { sql } from "drizzle-orm";

const version = "1.29.0";

export default async function migration() {
    console.log(`Running setup script ${version}...`);

    try {
        await db.execute(sql`BEGIN`);

        await db.execute(sql`ALTER TABLE "targets" ADD COLUMN "name" varchar;`);
        await db.execute(
            sql`CREATE UNIQUE INDEX "idx_targets_resourceid_name" ON "targets" ("resourceId", "name");`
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
