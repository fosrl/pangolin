import { CommandModule } from "yargs";
import readline from "node:readline/promises";
import {
    findDuplicateIdpUsers,
    mergeAllDuplicateUsers,
    mergeDuplicateUser,
    type DuplicateUserSet,
    type MergeSummary
} from "@server/lib/duplicateIdpUsers";

/**
 * Identity provider users that exist more than once (same IdP and username).
 * 1.28.0 won't upgrade the database until they're merged. Works on a database
 * whose 1.28.0 migration failed: fix it, then restart Pangolin.
 */

function printSets(sets: DuplicateUserSet[]) {
    for (const set of sets) {
        console.log(
            `\nIdP ${set.idpId}${set.idpName ? ` "${set.idpName}"` : ""}, username "${set.username}"`
        );
        set.accounts.forEach((a, i) => {
            console.log(
                `  ${a.userId}  email: ${a.email ?? "-"}  created: ${a.dateCreated}  orgs: ${a.orgs}  roles: ${a.roles}  grants: ${a.grants}  devices: ${a.devices}  sessions: ${a.sessions}${i === 0 ? "   <- suggested to keep" : ""}`
            );
        });
    }
}

function printSummary(s: MergeSummary, dryRun: boolean) {
    const moved = Object.entries(s.moved)
        .filter(([, n]) => n > 0)
        .map(([label, n]) => `${n} ${label}`);
    if (s.ownershipsMoved > 0) {
        moved.push(`ownership of ${s.ownershipsMoved} org(s)`);
    }
    console.log(
        `${dryRun ? "Would merge" : "Merged"} ${s.removeId} into ${s.keepId}: ${moved.length ? `moved ${moved.join(", ")}` : "nothing to move"}; ${dryRun ? "would delete" : "deleted"} ${s.removeId}`
    );
}

async function confirm(question: string): Promise<boolean> {
    if (!process.stdin.isTTY) {
        console.error(
            "Not running in a terminal: pass --yes to merge without confirming (or run with docker exec -it)."
        );
        return false;
    }
    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout
    });
    const answer = await rl.question(`${question} [y/N] `);
    rl.close();
    return answer.trim().toLowerCase() === "y";
}

const list: CommandModule<{}, {}> = {
    command: "list",
    describe:
        "List identity provider users that exist more than once, with what each account has",
    handler: async () => {
        try {
            const sets = await findDuplicateIdpUsers();
            if (sets.length === 0) {
                console.log("No duplicate identity provider users.");
                process.exit(0);
            }
            console.log(`${sets.length} duplicated user(s):`);
            printSets(sets);
            console.log(
                "\nMerge them all into the suggested accounts:\n  pangctl duplicate-users merge --all\nor one at a time:\n  pangctl duplicate-users merge --keep <id> --remove <id>"
            );
            process.exit(0);
        } catch (error) {
            console.error("Error listing duplicate users:", error);
            process.exit(1);
        }
    }
};

type MergeArgs = {
    keep?: string;
    remove?: string;
    all: boolean;
    yes: boolean;
    "dry-run": boolean;
};

const merge: CommandModule<{}, MergeArgs> = {
    command: "merge",
    describe:
        "Merge a duplicate account into the one to keep: moves its org memberships, roles, ownerships and access grants, then deletes it",
    builder: (yargs) =>
        yargs
            .option("keep", {
                type: "string",
                describe: "ID of the account to keep"
            })
            .option("remove", {
                type: "string",
                describe: "ID of the duplicate account to merge and delete"
            })
            .option("all", {
                type: "boolean",
                default: false,
                describe:
                    "Merge every duplicate into its suggested account (see list)"
            })
            .option("yes", {
                type: "boolean",
                default: false,
                describe: "Don't ask for confirmation (with --all)"
            })
            .option("dry-run", {
                type: "boolean",
                default: false,
                describe: "Show what would be done without changing anything"
            })
            .check((argv) => {
                if (argv.all && (argv.keep || argv.remove)) {
                    throw new Error("Use either --all or --keep and --remove");
                }
                if (!argv.all && !(argv.keep && argv.remove)) {
                    throw new Error("Pass --keep and --remove, or --all");
                }
                return true;
            }),
    handler: async (argv) => {
        const dryRun = argv["dry-run"];
        try {
            if (!argv.all) {
                const summary = await mergeDuplicateUser(
                    argv.keep!,
                    argv.remove!,
                    { dryRun: dryRun }
                );
                printSummary(summary, dryRun);
                process.exit(0);
            }

            const sets = await findDuplicateIdpUsers();
            if (sets.length === 0) {
                console.log("No duplicate identity provider users.");
                process.exit(0);
            }
            printSets(sets);
            console.log("");

            if (!dryRun && !argv.yes) {
                const ok = await confirm(
                    `Merge ${sets.length} duplicated user(s) into the suggested accounts? The other accounts are deleted.`
                );
                if (!ok) {
                    console.log("Nothing changed.");
                    process.exit(1);
                }
            }

            const summaries = await mergeAllDuplicateUsers({
                dryRun: dryRun
            });
            summaries.forEach((s) => printSummary(s, dryRun));
            if (!dryRun) {
                console.log(
                    "\nDone. If Pangolin's 1.28.0 upgrade stopped because of these users, restart Pangolin to run it again."
                );
            }
            process.exit(0);
        } catch (error) {
            console.error("Error merging duplicate users:", error);
            process.exit(1);
        }
    }
};

export const duplicateUsers: CommandModule<{}, {}> = {
    command: "duplicate-users",
    describe:
        "Find and merge identity provider users that exist more than once (needed before upgrading to 1.28.0)",
    builder: (yargs) => yargs.command(list).command(merge).demandCommand(),
    handler: () => {}
};
