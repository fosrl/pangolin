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

/** How long guardrails may hold the event loop before letting others run. */
const MAX_SLICE_MS = 10;

/**
 * Splits a long scan into slices. The gateway shares its process with every
 * other request, and scanning a long conversation can take hundreds of
 * milliseconds, so scans check `due()` between steps and `pause()` when it
 * is time to let other work run.
 */
export class Pacer {
    private sliceStart = performance.now();

    due(): boolean {
        return performance.now() - this.sliceStart >= MAX_SLICE_MS;
    }

    async pause(): Promise<void> {
        await new Promise<void>((resolve) => setImmediate(resolve));
        this.sliceStart = performance.now();
    }
}
