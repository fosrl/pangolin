import { APP_PATH } from "@server/lib/consts";
import Database from "better-sqlite3";
import path from "path";

const version = "1.28.2";

export default async function migration() {
    console.log(`Running setup script ${version}...`);

    const location = path.join(APP_PATH, "db", "db.sqlite");
    const db = new Database(location);

    try {
        db.transaction(() => {
            db.prepare(
                `ALTER TABLE 'idpOrg' ADD 'lastSyncAttemptedAt' integer;`
            ).run();
            db.prepare(`ALTER TABLE 'idpOrg' ADD 'lastSyncStatus' text;`).run();
            db.prepare(`ALTER TABLE 'idpOrg' ADD 'lastSyncError' text;`).run();
            db.prepare(
                `ALTER TABLE 'idpOrg' ADD 'lastSyncUsersSkipped' integer;`
            ).run();
        })();

        console.log("Migrated database");
    } catch (e) {
        console.log("Failed to migrate db:", e);
        throw e;
    }

    console.log(`${version} migration complete`);
}
