import { MessageHandler } from "@server/routers/ws";
import logger from "@server/logger";
import { Newt } from "@server/db";
import { applyNewtDockerBlueprint } from "@server/lib/blueprints/applyNewtDockerBlueprint";
import cache from "#dynamic/lib/cache"; // not using regional here because we dont know where the site is
import {
    ContainerChunkBatch,
    completedContainers,
    isValidContainerChunk,
    mergeContainerChunk
} from "./containerChunks";

export const handleDockerStatusMessage: MessageHandler = async (context) => {
    const { message, client, sendToClient } = context;
    const newt = client as Newt;

    logger.debug("Handling Docker socket check response");

    if (!newt) {
        logger.warn("Newt not found");
        return;
    }

    logger.debug(`Newt ID: ${newt.newtId}, Site ID: ${newt.siteId}`);
    const { available, socketPath } = message.data;

    logger.debug(
        `Docker socket availability for Newt ${newt.newtId}: available=${available}, socketPath=${socketPath}`
    );

    if (available) {
        logger.debug(`Newt ${newt.newtId} has Docker socket access`);
        await cache.set(`${newt.newtId}:socketPath`, socketPath, 0);
        await cache.set(`${newt.newtId}:isAvailable`, available, 0);
    } else {
        logger.debug(`Newt ${newt.newtId} does not have Docker socket access`);
    }

    return;
};

// A partial batch is dropped if the rest of it never arrives.
const CONTAINER_CHUNK_TTL_SECONDS = 120;

async function processContainerList(newt: Newt, containers: any) {
    logger.debug(
        `Docker containers for Newt ${newt.newtId}: ${containers ? containers.length : 0}`
    );

    if (containers && containers.length > 0) {
        await cache.set(`${newt.newtId}:dockerContainers`, containers, 0);
    } else {
        logger.debug(`Newt ${newt.newtId} does not have Docker containers`);
    }

    if (!newt.siteId) {
        logger.debug("Newt has no site!");
        return;
    }

    await applyNewtDockerBlueprint(newt.siteId, newt.newtId, containers);
}

export const handleDockerContainersMessage: MessageHandler = async (
    context
) => {
    const { message, client, sendToClient } = context;
    const newt = client as Newt;

    logger.debug("Handling Docker containers response");

    if (!newt) {
        logger.warn("Newt not found");
        return;
    }

    logger.debug(`Newt ID: ${newt.newtId}, Site ID: ${newt.siteId}`);
    const { containers, chunkIndex, totalChunks, batchId } = message.data;

    // A short list arrives as a single untagged message, the shape newt has
    // always sent, so an older newt keeps working unchanged.
    if (typeof totalChunks !== "number" || totalChunks <= 1) {
        await processContainerList(newt, containers);
        return;
    }

    if (!isValidContainerChunk({ batchId, chunkIndex, totalChunks })) {
        logger.warn(
            `Discarding container chunk from Newt ${newt.newtId}: chunkIndex=${chunkIndex}, totalChunks=${totalChunks}, batchId=${batchId}`
        );
        return;
    }

    const chunkKey = `${newt.newtId}:dockerContainersChunks`;
    const existing = await cache.get<ContainerChunkBatch>(chunkKey);

    if (existing && existing.batchId !== batchId) {
        logger.debug(
            `Batch ${batchId} supersedes in progress batch ${existing.batchId} for Newt ${newt.newtId}`
        );
    }

    const batch = mergeContainerChunk(existing, {
        batchId,
        chunkIndex,
        totalChunks,
        containers
    });

    logger.debug(
        `Received container chunk ${chunkIndex + 1}/${totalChunks} for Newt ${newt.newtId} batch=${batchId}`
    );

    const reassembled = completedContainers(batch);
    if (reassembled === null) {
        await cache.set(chunkKey, batch, CONTAINER_CHUNK_TTL_SECONDS);
        return;
    }

    await cache.del(chunkKey);
    logger.debug(
        `Reassembled ${reassembled.length} containers for Newt ${newt.newtId} batch=${batchId}`
    );
    await processContainerList(newt, reassembled);
};
