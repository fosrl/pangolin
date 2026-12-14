import {
    clients,
    db,
    orgs,
    userOrgs,
    users,
    type Client,
    type Org,
    type Transaction
} from "@server/db";
import { rebuildClientAssociationsFromClient } from "@server/lib/rebuildClientAssociations";
import { removeUserFromOrg } from "@server/lib/userOrg";
import logger from "@server/logger";
import { sendTerminateClient } from "@server/routers/client/terminate";
import { OlmErrorCodes } from "@server/routers/olm/error";
import { eq, inArray } from "drizzle-orm";

// stays under the bound-parameter limits of SQLite and Postgres
const CHUNK_SIZE = 500;

function chunk<T>(items: T[]): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += CHUNK_SIZE) {
        chunks.push(items.slice(i, i + CHUNK_SIZE));
    }
    return chunks;
}

/**
 * Prepares users for deletion. Deleting a user cascades to their memberships,
 * clients and devices in the database, which skips everything
 * `removeUserOrg` does. Call this inside the transaction that deletes them,
 * before the delete. It:
 * - removes them from every org (grants, roles, access tokens, user usage)
 * - returns their clients: pass them to `cleanUpDeletedUserClients` after the
 *   transaction commits
 */
export async function detachUsers(
    userIds: string[],
    trx: Transaction
): Promise<Client[]> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) {
        return [];
    }

    const memberships: { org: Org; userId: string }[] = [];
    const userClients: Client[] = [];
    for (const idChunk of chunk(ids)) {
        memberships.push(
            ...(await trx
                .select({ org: orgs, userId: userOrgs.userId })
                .from(userOrgs)
                .innerJoin(orgs, eq(orgs.orgId, userOrgs.orgId))
                .where(inArray(userOrgs.userId, idChunk)))
        );
        userClients.push(
            ...(await trx
                .select()
                .from(clients)
                .where(inArray(clients.userId, idChunk)))
        );
    }

    for (const { org, userId } of memberships) {
        await removeUserFromOrg(org, userId, trx);
    }

    return userClients;
}

/** `detachUsers` for every user of the IdP, before deleting the IdP. */
export async function detachIdpUsers(
    idpId: number,
    trx: Transaction
): Promise<Client[]> {
    const userIds = await trx
        .select({ userId: users.userId })
        .from(users)
        .where(eq(users.idpId, idpId))
        .then((rows) => rows.map((r) => r.userId));

    return detachUsers(userIds, trx);
}

/**
 * Terminates the devices of deleted clients and removes them from their sites,
 * as `calculateUserClientsForOrgs` does for the clients it deletes. Call it
 * after the transaction that deleted them commits. Runs in the background.
 */
export function cleanUpDeletedUserClients(deletedClients: Client[]): void {
    for (const client of deletedClients) {
        if (client.olmId) {
            sendTerminateClient(
                client.clientId,
                OlmErrorCodes.TERMINATED_DELETED,
                client.olmId
            ).catch((error) => {
                logger.error(
                    `Error terminating client ${client.clientId} of a deleted user`,
                    { error }
                );
            });
        }

        rebuildClientAssociationsFromClient(client).catch((error) => {
            logger.error(
                `Error cleaning up associations of client ${client.clientId} of a deleted user`,
                { error }
            );
        });
    }
}
