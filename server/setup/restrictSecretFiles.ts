import fs from "fs";
import path from "path";
import {
    APP_PATH,
    configFilePath1,
    configFilePath2,
    privateConfigFilePath1
} from "@server/lib/consts";
import { restrictToOwner } from "@server/lib/restrictToOwner";
import logger from "@server/logger";

// The config files hold server.secret and other credentials, and the SQLite
// database and its migration backups hold all of Pangolin's data. Installs
// made before these files were created owner-only still have them readable
// by every local user (0644), so restrict them at startup.
export function restrictSecretFiles() {
    const dbDir = path.join(APP_PATH, "db");
    const backupsDir = path.join(dbDir, "backups");
    const backups = fs.existsSync(backupsDir)
        ? fs.readdirSync(backupsDir).map((name) => path.join(backupsDir, name))
        : [];

    const { restricted, failed } = restrictToOwner([
        configFilePath1,
        configFilePath2,
        privateConfigFilePath1,
        ...["", "-wal", "-shm", "-journal"].map((suffix) =>
            path.join(dbDir, `db.sqlite${suffix}`)
        ),
        ...backups
    ]);

    if (restricted.length > 0) {
        logger.info(
            `Restricted to owner-only access: ${restricted.join(", ")}`
        );
    }
    for (const { file, error } of failed) {
        const message = `Could not restrict the permissions of ${file}: ${error.message}`;
        // A read-only mount, such as a Kubernetes ConfigMap or Secret, keeps
        // the mode its volume sets.
        if (error.code === "EROFS") {
            logger.debug(message);
        } else {
            logger.warn(message);
        }
    }
}
