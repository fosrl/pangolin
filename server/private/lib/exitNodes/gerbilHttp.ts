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

import axios from "axios";
import logger from "@server/logger";
import { hasExitNodeCheckedIn } from "@server/lib/exitNodes";

export const GERBIL_REQUEST_TIMEOUT_MS = 8000;

export type GerbilHttpMethod = "POST" | "DELETE" | "GET" | "PUT";

export interface GerbilHttpRequest {
    localPath: string;
    method?: GerbilHttpMethod;
    data?: any;
    queryParams?: Record<string, string>;
}

/**
 * Calls a gerbil's HTTP API at hostname. Throws on failure; the caller
 * decides whether to log it or pass it on.
 */
export async function requestGerbil(
    hostname: string,
    request: GerbilHttpRequest
): Promise<any> {
    const method = request.method || "POST";
    let url = `${hostname}${request.localPath}`;

    if (request.queryParams) {
        const params = new URLSearchParams(request.queryParams);
        url += `?${params.toString()}`;
    }

    const timeout = GERBIL_REQUEST_TIMEOUT_MS;
    let response;

    switch (method) {
        case "POST":
            response = await axios.post(url, request.data, {
                headers: { "Content-Type": "application/json" },
                timeout
            });
            break;
        case "DELETE":
            response = await axios.delete(url, { timeout });
            break;
        case "GET":
            response = await axios.get(url, { timeout });
            break;
        case "PUT":
            response = await axios.put(url, request.data, {
                headers: { "Content-Type": "application/json" },
                timeout
            });
            break;
        default:
            throw new Error(`Unsupported HTTP method: ${method}`);
    }

    logger.debug(`Exit node request successful:`, {
        method,
        url,
        status: response.data.status
    });

    return response.data;
}

export function describeGerbilError(
    error: unknown,
    method: string,
    hostname: string
): string {
    return axios.isAxiosError(error)
        ? `Error making ${method} request (can Pangolin see Gerbil HTTP API?) for exit node at ${hostname} (status: ${error.response?.status}): ${error.message}`
        : `Error making ${method} request for exit node at ${hostname}: ${error}`;
}

/**
 * The exit node (gerbil) may still be starting up and not yet reachable.
 * Until it has checked in at least once, log at a lower level since that is
 * expected; once it has checked in, a failure is a real problem.
 */
export function logGerbilError(exitNodeId: number, message: string): void {
    if (hasExitNodeCheckedIn(exitNodeId)) {
        logger.error(message);
    } else {
        logger.warn(
            `${message} (exit node has not checked in yet since startup, this is expected briefly)`
        );
    }
}
