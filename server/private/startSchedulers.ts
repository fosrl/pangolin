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

import { build } from "@server/build";
import { startRemoteExitNodeOfflineChecker } from "./routers/remoteExitNode";
import { startExitNodeReconnectScheduler } from "./routers/remoteExitNode/exitNodeReconnectScheduler";
import { startSchedulers as ossStartSchedulers } from "@server/startSchedulers";
import { startIdpDirectorySyncScheduler } from "#private/lib/idpAPI/syncWorkflow";
import { startGerbilRelayListener } from "#private/lib/exitNodes/gerbilRelay";
import logger from "@server/logger";

export function startSchedulers() {
    if (build != "saas") {
        startRemoteExitNodeOfflineChecker(); // this is to handle the offline check for remote exit nodes
        startExitNodeReconnectScheduler(); // check pending exit node reconnects and notify newts
    }
    startIdpDirectorySyncScheduler();
    // serve gerbil requests relayed over redis for exit nodes in "redis" commsMode
    startGerbilRelayListener().catch((error) =>
        logger.error(`Gerbil relay listener failed to start: ${error}`)
    );
    ossStartSchedulers();
}
