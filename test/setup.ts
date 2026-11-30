// Preloaded before every test file by `npm test` (see package.json and
// docs/testing.md).
//
// Tests run against the dev environment you already set up with
// `npm run dev:setup`: the generated build files, config/config.yml and the
// database it points at. They never create a database. On SQLite, importing
// anything that reaches @server/db opens config/db/db.sqlite and would create
// an empty file if it were missing, so stop here first with a useful message.
import fs from "node:fs";

// The app imports this before anything else (server/index.ts). Schemas in the
// import chain call .openapi(), so tests need it too.
import "@server/extendZod";

function fail(message: string): never {
    throw new Error(`[test setup] ${message}`);
}

if (process.env.ENVIRONMENT === "prod") {
    fail("refusing to run tests with ENVIRONMENT=prod");
}

for (const generated of ["server/build.ts", "server/db/index.ts"]) {
    if (!fs.existsSync(generated)) {
        fail(
            `missing ${generated}. Run \`npm run set:oss\` and \`npm run set:sqlite\` (or set:pg) first.`
        );
    }
}

if (
    !fs.existsSync("config/config.yml") &&
    !fs.existsSync("config/config.yaml")
) {
    fail(
        "missing config/config.yml. Run `npm run dev:setup`, and run tests from the repo root."
    );
}

const usesSqlite = fs
    .readFileSync("server/db/index.ts", "utf8")
    .includes('"./sqlite"');
if (usesSqlite && !fs.existsSync("config/db/db.sqlite")) {
    fail(
        "config/db/db.sqlite does not exist. Tests use your existing dev database and never create one. Run `npm run db:push` (or `npm run dev:setup`) first."
    );
}
