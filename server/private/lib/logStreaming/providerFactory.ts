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

import { HttpConfig, S3Config } from "./types";
import { LogDestinationProvider } from "./providers/LogDestinationProvider";
import { HttpLogDestination } from "./providers/HttpLogDestination";
import { S3LogDestination } from "./providers/S3LogDestination";

/**
 * Instantiate the correct LogDestinationProvider for the given destination
 * type string. Returns `null` for unknown types.
 *
 * To add a new provider:
 *  1. Implement `LogDestinationProvider` in a new file under `providers/`
 *  2. Add a `case` here
 */
export function createLogDestinationProvider(
    type: string,
    config: unknown
): LogDestinationProvider | null {
    switch (type) {
        case "http":
            return new HttpLogDestination(config as HttpConfig);
        case "s3":
            return new S3LogDestination(config as S3Config);
        default:
            return null;
    }
}
