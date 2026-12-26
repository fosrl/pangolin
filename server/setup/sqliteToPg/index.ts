// Entry point of dist/migrate-sqlite-to-pg.mjs.
import { HELP, parseArgs, UsageError, type Options } from "./args";
import { runMigration } from "./run";

async function main(argv: string[]): Promise<number> {
    if (argv.includes("--help")) {
        console.log(HELP);
        return 0;
    }
    let options: Options;
    try {
        options = parseArgs(argv, process.env);
    } catch (error) {
        if (!(error instanceof UsageError)) {
            throw error;
        }
        console.error(`error: ${error.message} (see --help)`);
        return 64;
    }
    return runMigration(options);
}

// not process.exit: that would cut off output that is still being written
process.exitCode = await main(process.argv.slice(2));
