/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

// Standalone entry point that runs only the event-streaming log forwarder
// against an existing Pangolin database, without the API, dashboard or
// schedulers. SaaS runs it as its own container: the main server does not
// start the manager on that build (see lib/logStreaming/index.ts).
// Migrations are left to the main Pangolin server that owns the database.
// Must stay the first import - see logStreamerRunMode.ts
import "./logStreamerRunMode";
import "@server/extendZod";

import http from "http";
import logger from "@server/logger";
// Imported directly rather than through lib/logStreaming/index.ts, which
// starts its own singleton on non-SaaS builds
import { LogStreamingManager } from "#private/lib/logStreaming/LogStreamingManager";

// The streamer has no other listener, so this also keeps the process alive
// (the manager's poll timer is unref'd)
const HEALTHCHECK_PORT = 8054;

function start() {
    const manager = new LogStreamingManager();
    manager.start();
    logger.info("Log streamer started");

    const healthcheckServer = http.createServer((req, res) => {
        if (req.url === "/healthz") {
            res.writeHead(200, { "Content-Type": "text/plain" });
            res.end("OK");
        } else {
            res.writeHead(404);
            res.end();
        }
    });
    healthcheckServer.listen(HEALTHCHECK_PORT, () => {
        logger.info(`Healthcheck server listening on port ${HEALTHCHECK_PORT}`);
    });

    let stopping = false;
    const shutdown = async () => {
        if (stopping) return;
        stopping = true;
        try {
            healthcheckServer.close();
            // Waits for an in-progress poll so its cursor update is saved
            await manager.shutdown();
        } catch (error) {
            logger.error("Error during log streamer shutdown:", error);
        }
        process.exit(0);
    };

    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
}

try {
    start();
} catch (error) {
    logger.error("Failed to start log streamer:", error);
    process.exit(1);
}
