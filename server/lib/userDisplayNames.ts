import { primaryDb, users } from "@server/db";
import { inArray } from "drizzle-orm";
import { getUserDisplayName } from "@app/lib/getUserDisplayName";

export type UserNames = {
    email: string | null;
    name: string | null;
    displayName: string;
};

// Keeps each query under the bind parameter limits of SQLite and Postgres
const CHUNK_SIZE = 1000;

/**
 * Looks up the current names of users by ID. Ids may repeat or be empty; users
 * that no longer exist are missing from the result.
 *
 * This is a separate query rather than a join because the logs can live in a
 * different database than the users.
 */
export async function getUserNames(
    userIds: (string | null | undefined)[]
): Promise<Map<string, UserNames>> {
    const uniqueIds = [...new Set(userIds.filter((id): id is string => !!id))];
    const names = new Map<string, UserNames>();

    for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
        const rows = await primaryDb
            .select({
                userId: users.userId,
                email: users.email,
                name: users.name,
                username: users.username
            })
            .from(users)
            .where(inArray(users.userId, uniqueIds.slice(i, i + CHUNK_SIZE)));

        for (const row of rows) {
            names.set(row.userId, {
                email: row.email,
                name: row.name,
                displayName: getUserDisplayName(row)
            });
        }
    }

    return names;
}
