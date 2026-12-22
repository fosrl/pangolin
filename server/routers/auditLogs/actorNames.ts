import { getUserNames, type UserNames } from "@server/lib/userDisplayNames";

type LogActor = {
    actor: string | null;
    actorType: string | null;
    actorId: string | null;
};

export type ActorFilterOption = {
    id: string;
    type: string | null;
    name: string;
};

function getActorUserNames(rows: LogActor[]) {
    return getUserNames(
        rows.map((row) => (row.actorType === "user" ? row.actorId : null))
    );
}

function resolveName(
    row: LogActor,
    names: Awaited<ReturnType<typeof getActorUserNames>>
): string | null {
    const user =
        row.actorType === "user" && row.actorId
            ? names.get(row.actorId)
            : undefined;
    // API keys and deleted users keep the name saved with the log
    return user?.displayName || row.actor;
}

/** Adds the current display name of the actor to each log row. */
export async function withActorDisplayNames<T extends LogActor>(
    logs: T[]
): Promise<(T & { actorDisplayName: string | null })[]> {
    const names = await getActorUserNames(logs);
    return logs.map((log) => ({
        ...log,
        actorDisplayName: resolveName(log, names)
    }));
}

/** Adds the current display name of the user to each log row. */
export async function withUserDisplayNames<T extends { userId: string | null }>(
    logs: T[]
): Promise<(T & { userDisplayName: string | null })[]> {
    const names = await getUserNames(logs.map((log) => log.userId));
    return logs.map((log) => ({
        ...log,
        userDisplayName: log.userId
            ? (names.get(log.userId)?.displayName ?? null)
            : null
    }));
}

/**
 * Builds the actor filter values from the distinct actors in a log. `actors`
 * are the saved names (for the `actor` filter), `actorOptions` has one entry
 * per actor ID (for the `actorId` filter).
 */
export async function getActorFilterAttributes(rows: LogActor[]): Promise<{
    actors: string[];
    actorOptions: ActorFilterOption[];
}> {
    const names = await getActorUserNames(rows);
    const actors = new Set<string>();
    const options = new Map<string, ActorFilterOption>();

    for (const row of rows) {
        if (row.actor !== null) {
            actors.add(row.actor);
        }
        if (row.actorId) {
            options.set(row.actorId, {
                id: row.actorId,
                type: row.actorType,
                name: resolveName(row, names) || row.actorId
            });
        }
    }

    return {
        actors: [...actors],
        actorOptions: [...options.values()].sort(
            (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
        )
    };
}

/** Filter options for logs that are filtered by user ID. */
export function toUserFilterOptions(names: Map<string, UserNames>) {
    return [...names]
        .map(([id, { email, displayName }]) => ({ id, email, displayName }))
        .sort((a, b) => a.displayName.localeCompare(b.displayName));
}
