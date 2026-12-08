import { db, driver } from "@server/db";
import { sql, type SQL } from "drizzle-orm";

/**
 * Finds and merges identity provider users that exist more than once (same
 * `idpId` and `username`). 1.28.0 adds a unique index on those columns and
 * refuses to upgrade while duplicates exist; `pangctl duplicate-users` uses
 * this to fix them.
 *
 * Everything here is raw SQL on columns that exist in both the 1.27 and 1.28
 * schemas, so it works on a database whose 1.28.0 migration failed (e.g.
 * `userOrgs.autoProvisioned` vs `autoManaged`: rows are copied with whatever
 * columns the table has).
 */

type SqliteConn = { all(query: SQL): unknown; run(query: SQL): unknown };
type PgConn = {
    execute(query: SQL): Promise<{ rows: unknown[] }>;
    transaction<T>(fn: (tx: PgConn) => Promise<T>): Promise<T>;
};
type Conn = SqliteConn | PgConn;

async function all<T>(conn: Conn, query: SQL): Promise<T[]> {
    if (driver === "pg") {
        return (await (conn as PgConn).execute(query)).rows as T[];
    }
    return (conn as SqliteConn).all(query) as T[];
}

async function run(conn: Conn, query: SQL): Promise<void> {
    if (driver === "pg") {
        await (conn as PgConn).execute(query);
    } else {
        (conn as SqliteConn).run(query);
    }
}

class Rollback extends Error {}

/** Runs `fn` in a transaction; rolled back instead of committed when `dryRun`. */
async function inTransaction<T>(
    dryRun: boolean,
    fn: (conn: Conn) => Promise<T>
): Promise<T> {
    let result: T | undefined;
    if (driver === "pg") {
        try {
            await (db as unknown as PgConn).transaction(async (tx) => {
                result = await fn(tx);
                if (dryRun) throw new Rollback();
            });
        } catch (e) {
            if (!(e instanceof Rollback)) throw e;
        }
        return result as T;
    }

    // a single connection: plain BEGIN/COMMIT (drizzle's sqlite transaction
    // doesn't wait for an async callback)
    const conn = db as unknown as SqliteConn;
    conn.run(sql`BEGIN`);
    try {
        result = await fn(conn);
        conn.run(dryRun ? sql`ROLLBACK` : sql`COMMIT`);
    } catch (e) {
        conn.run(sql`ROLLBACK`);
        throw e;
    }
    return result;
}

const columnsCache = new Map<string, string[]>();

/** The table's columns, empty when the table doesn't exist. */
async function columnsOf(conn: Conn, table: string): Promise<string[]> {
    const cached = columnsCache.get(table);
    if (cached) return cached;
    const rows =
        driver === "pg"
            ? await all<{ name: string }>(
                  conn,
                  sql`SELECT column_name AS "name" FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ${table}`
              )
            : await all<{ name: string }>(
                  conn,
                  sql`SELECT "name" FROM pragma_table_info(${table})`
              );
    const columns = rows.map((r) => r.name);
    columnsCache.set(table, columns);
    return columns;
}

/**
 * The per-user tables a merge moves onto the kept account, with the columns
 * that identify a row for a user (a row the kept account already has is
 * skipped). Everything else of the removed account (sessions, devices,
 * security keys...) is deleted with it.
 */
const USER_TABLES: { table: string; key: string[]; label: string }[] = [
    { table: "userOrgs", key: ["orgId"], label: "org memberships" },
    { table: "userOrgRoles", key: ["orgId", "roleId"], label: "roles" },
    { table: "userResources", key: ["resourceId"], label: "resource grants" },
    { table: "userSites", key: ["siteId"], label: "site grants" },
    {
        table: "userSiteResources",
        key: ["siteResourceId"],
        label: "private resource grants"
    },
    { table: "userClients", key: ["clientId"], label: "client grants" },
    {
        table: "userPolicies",
        key: ["resourcePolicyId"],
        label: "policy grants"
    }
];

const GRANT_TABLES = [
    "userResources",
    "userSites",
    "userSiteResources",
    "userClients",
    "userPolicies"
];

export type DuplicateAccount = {
    userId: string;
    email: string | null;
    dateCreated: string;
    orgs: number;
    roles: number;
    grants: number;
    devices: number;
    sessions: number;
};

export type DuplicateUserSet = {
    idpId: number;
    idpName: string | null;
    username: string;
    /** Suggested account to keep first. */
    accounts: DuplicateAccount[];
};

async function countRows(
    conn: Conn,
    table: string,
    userId: string
): Promise<number> {
    if ((await columnsOf(conn, table)).length === 0) return 0;
    const [row] = await all<{ n: number | string }>(
        conn,
        sql`SELECT count(*) AS "n" FROM ${sql.identifier(table)} WHERE "userId" = ${userId}`
    );
    return Number(row?.n ?? 0);
}

/**
 * The account to keep comes first: the one in use (most orgs, then roles and
 * grants, then sessions, then devices), else the oldest.
 */
function compareAccounts(a: DuplicateAccount, b: DuplicateAccount): number {
    return (
        b.orgs - a.orgs ||
        b.roles + b.grants - (a.roles + a.grants) ||
        b.sessions - a.sessions ||
        b.devices - a.devices ||
        a.dateCreated.localeCompare(b.dateCreated) ||
        a.userId.localeCompare(b.userId)
    );
}

/** Every duplicated IdP user, with what each account has. */
export async function findDuplicateIdpUsers(
    conn: Conn = db as unknown as Conn
): Promise<DuplicateUserSet[]> {
    const rows = await all<{
        userId: string;
        idpId: number | string;
        idpName: string | null;
        username: string;
        email: string | null;
        dateCreated: string;
    }>(
        conn,
        sql`
            SELECT "u"."id" AS "userId", "u"."idpId" AS "idpId", "i"."name" AS "idpName",
                   "u"."username" AS "username", "u"."email" AS "email",
                   "u"."dateCreated" AS "dateCreated"
            FROM "user" "u"
            LEFT JOIN "idp" "i" ON "i"."idpId" = "u"."idpId"
            WHERE "u"."idpId" IS NOT NULL
              AND EXISTS (
                  SELECT 1 FROM "user" "o"
                  WHERE "o"."idpId" = "u"."idpId"
                    AND "o"."username" = "u"."username"
                    AND "o"."id" <> "u"."id"
              )
            ORDER BY "u"."idpId", "u"."username", "u"."dateCreated", "u"."id"
        `
    );

    const sets = new Map<string, DuplicateUserSet>();
    for (const row of rows) {
        const idpId = Number(row.idpId);
        const key = `${idpId}\u0000${row.username}`;
        let set = sets.get(key);
        if (!set) {
            set = {
                idpId,
                idpName: row.idpName,
                username: row.username,
                accounts: []
            };
            sets.set(key, set);
        }

        let grants = 0;
        for (const table of GRANT_TABLES) {
            grants += await countRows(conn, table, row.userId);
        }
        set.accounts.push({
            userId: row.userId,
            email: row.email,
            dateCreated: row.dateCreated,
            orgs: await countRows(conn, "userOrgs", row.userId),
            roles: await countRows(conn, "userOrgRoles", row.userId),
            grants,
            devices: await countRows(conn, "clients", row.userId),
            sessions: await countRows(conn, "session", row.userId)
        });
    }

    for (const set of sets.values()) {
        set.accounts.sort(compareAccounts);
    }
    return [...sets.values()];
}

export type MergeSummary = {
    keepId: string;
    removeId: string;
    /** Rows moved onto the kept account, per table label. */
    moved: Record<string, number>;
    /** Orgs where the kept account was made owner (the removed one was). */
    ownershipsMoved: number;
};

async function mergeInto(
    conn: Conn,
    keepId: string,
    removeId: string
): Promise<MergeSummary> {
    const users = await all<{
        id: string;
        idpId: number | string | null;
        username: string;
    }>(
        conn,
        sql`SELECT "id", "idpId", "username" FROM "user" WHERE "id" IN (${keepId}, ${removeId})`
    );
    const keep = users.find((u) => u.id === keepId);
    const remove = users.find((u) => u.id === removeId);
    if (!keep) throw new Error(`No user with id ${keepId}`);
    if (!remove) throw new Error(`No user with id ${removeId}`);
    if (
        keep.idpId === null ||
        Number(keep.idpId) !== Number(remove.idpId) ||
        keep.username !== remove.username
    ) {
        throw new Error(
            `Users ${keepId} and ${removeId} aren't duplicates: they must have the same identity provider and username`
        );
    }

    const summary: MergeSummary = {
        keepId,
        removeId,
        moved: {},
        ownershipsMoved: 0
    };

    for (const { table, key, label } of USER_TABLES) {
        const columns = await columnsOf(conn, table);
        if (columns.length === 0) continue;
        const otherColumns = columns.filter((c) => c !== "userId");

        const existing = await all<Record<string, unknown>>(
            conn,
            sql`SELECT ${sql.join(
                key.map((c) => sql.identifier(c)),
                sql`, `
            )} FROM ${sql.identifier(table)} WHERE "userId" = ${keepId}`
        );
        const keyOf = (row: Record<string, unknown>) =>
            JSON.stringify(key.map((c) => String(row[c])));
        const seen = new Set(existing.map(keyOf));

        const rows = await all<Record<string, unknown>>(
            conn,
            sql`SELECT * FROM ${sql.identifier(table)} WHERE "userId" = ${removeId}`
        );
        // the owner row first, if the removed account has the same org twice
        if (table === "userOrgs") {
            rows.sort((a, b) => Number(!!b.isOwner) - Number(!!a.isOwner));
        }

        let moved = 0;
        for (const row of rows) {
            const k = keyOf(row);
            if (seen.has(k)) continue;
            seen.add(k);
            await run(
                conn,
                sql`INSERT INTO ${sql.identifier(table)} ("userId", ${sql.join(
                    otherColumns.map((c) => sql.identifier(c)),
                    sql`, `
                )}) VALUES (${keepId}, ${sql.join(
                    otherColumns.map((c) => sql`${row[c] ?? null}`),
                    sql`, `
                )})`
            );
            moved++;
        }
        summary.moved[label] = moved;
    }

    // orgs both accounts were in, owned by the removed one
    const owned = await all<{ orgId: string }>(
        conn,
        sql`
            SELECT "k"."orgId" AS "orgId" FROM "userOrgs" "k"
            WHERE "k"."userId" = ${keepId} AND "k"."isOwner" = false
              AND EXISTS (
                  SELECT 1 FROM "userOrgs" "r"
                  WHERE "r"."userId" = ${removeId} AND "r"."orgId" = "k"."orgId" AND "r"."isOwner" = true
              )
        `
    );
    for (const { orgId } of owned) {
        await run(
            conn,
            sql`UPDATE "userOrgs" SET "isOwner" = true WHERE "userId" = ${keepId} AND "orgId" = ${orgId}`
        );
    }
    summary.ownershipsMoved = owned.length;

    // sessions, devices, security keys... are deleted with it
    await run(conn, sql`DELETE FROM "user" WHERE "id" = ${removeId}`);

    return summary;
}

/** Merges `removeId` into `keepId` (see `USER_TABLES`), then deletes `removeId`. */
export async function mergeDuplicateUser(
    keepId: string,
    removeId: string,
    { dryRun = false }: { dryRun?: boolean } = {}
): Promise<MergeSummary> {
    if (keepId === removeId) {
        throw new Error("--keep and --remove must be different users");
    }
    return inTransaction(dryRun, (conn) => mergeInto(conn, keepId, removeId));
}

/** Merges every duplicate set into its suggested account, in one transaction. */
export async function mergeAllDuplicateUsers({
    dryRun = false
}: { dryRun?: boolean } = {}): Promise<MergeSummary[]> {
    return inTransaction(dryRun, async (conn) => {
        const summaries: MergeSummary[] = [];
        for (const set of await findDuplicateIdpUsers(conn)) {
            const [keep, ...others] = set.accounts;
            for (const other of others) {
                summaries.push(
                    await mergeInto(conn, keep.userId, other.userId)
                );
            }
        }
        return summaries;
    });
}
