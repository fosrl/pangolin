// What the PostgreSQL server writes into its own log about this session.
//
// A rejected row goes there as "DETAIL: Failing row contains (...)". A server
// that logs statements also writes the bound values of those that succeed, and
// those are whole batches of rows: password hashes and keys among them.
import type { Client } from "pg";
import { finding, type Finding } from "./preflight";

// Errors: above the level of an error neither the row nor the statement is
// logged. A FATAL on this session, such as a termination, still is: only PANIC
// keeps the statement off it, and no bound batch goes with an error. Success:
// statements are logged with the level LOG, which fatal already hides; the
// settings after the first two do not rely on that.
// no statement logging, and no parameters in case one is left. Each of these
// takes a superuser or, from PostgreSQL 15, GRANT SET ON PARAMETER.
const RESTRICTED = [
    "log_min_messages = fatal",
    "log_min_error_statement = panic",
    "log_statement = 'none'",
    "log_min_duration_statement = -1",
    "log_min_duration_sample = -1",
    "log_transaction_sample_rate = 0",
    "log_parameter_max_length = 0"
];

const SHOWN = [
    "log_min_messages",
    "log_statement",
    "log_min_duration_statement",
    "log_min_duration_sample",
    "log_statement_sample_rate",
    "log_transaction_sample_rate",
    "log_parameter_max_length"
];

// The settings in force under which a statement that succeeds reaches the log
// with its parameters.
function loggingSettings(now: Record<string, string>): string[] {
    // These messages have the level LOG, which PostgreSQL ranks below FATAL:
    // from fatal on the server writes none of them.
    if (["fatal", "panic"].includes(now.log_min_messages)) {
        return [];
    }
    // zero keeps the parameters out of every such message
    if (now.log_parameter_max_length === "0") {
        return [];
    }
    const logging = {
        log_statement: ["mod", "all"].includes(now.log_statement),
        log_min_duration_statement: now.log_min_duration_statement !== "-1",
        log_min_duration_sample:
            now.log_min_duration_sample !== "-1" &&
            Number(now.log_statement_sample_rate) > 0,
        log_transaction_sample_rate: Number(now.log_transaction_sample_rate) > 0
    };
    return Object.entries(logging)
        .filter(([, on]) => on)
        .map(([name]) => name);
}

export type ServerLog = {
    // the user may not set all of it, so a rejected row can be logged
    restricted: boolean;
    // why the rows that are copied would be logged; empty if they would not
    logging: string[];
};

export async function quietServerLog(client: Client): Promise<ServerLog> {
    // any user may set these; the last three print query trees, which can
    // hold the bound values
    await client.query("SET log_parameter_max_length_on_error = 0");
    for (const tree of ["parse", "rewritten", "plan"]) {
        await client.query(`SET debug_print_${tree} = off`);
    }
    let restricted = false;
    for (const setting of RESTRICTED) {
        try {
            await client.query(`SET ${setting}`);
        } catch (error) {
            if ((error as { code?: unknown }).code !== "42501") {
                throw error;
            }
            restricted = true;
        }
    }
    if (!restricted) {
        return { restricted, logging: [] };
    }
    const columns = SHOWN.map(
        (name) => `current_setting('${name}') AS ${name}`
    );
    const { rows } = await client.query(`SELECT ${columns.join(", ")}`);
    return { restricted, logging: loggingSettings(rows[0]) };
}

export function serverLogFindings(
    { logging }: ServerLog,
    allowed: boolean
): Finding[] {
    if (logging.length === 0) {
        return [];
    }
    const effect = `the PostgreSQL server log receives the copied rows with their values, password hashes and keys among them (${logging.join(", ")})`;
    return [
        finding(
            "SERVER_LOG_VALUES",
            allowed ? "warning" : "error",
            "",
            allowed
                ? `${effect}: accepted by --allow-logged-values`
                : `${effect}: connect as a superuser, turn these settings off for this user, or run with --allow-logged-values`
        )
    ];
}
