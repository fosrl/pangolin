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

import logger from "@server/logger";
import { assertClaimTtl, createLocalCache } from "@server/lib/createLocalCache";
import { redisManager, regionalRedisManager } from "#private/lib/redis";

export const localCache = createLocalCache();

// Enough for the certificate info of every domain an exit node routes
const LOCAL_COPIES_MAX_KEYS = 50000;

// Log cache statistics periodically for monitoring
// setInterval(() => {
//     const stats = localCache.getStats();
//     logger.debug(
//         `Local cache stats - Keys: ${stats.keys}, Hits: ${stats.hits}, Misses: ${stats.misses}, Hit rate: ${stats.hits > 0 ? ((stats.hits / (stats.hits + stats.misses)) * 100).toFixed(2) : 0}%`
//     );
// }, 300000); // Every 5 minutes

/**
 * Adaptive cache that uses Redis when available in multi-node environments,
 * otherwise falls back to local memory cache for single-node deployments.
 */
class AdaptiveCache {
    // Copies of Redis values kept by getLocalFirst
    private readonly localCopies = createLocalCache(LOCAL_COPIES_MAX_KEYS);

    private useRedis(): boolean {
        return (
            redisManager.isRedisEnabled() &&
            redisManager.getHealthStatus().isHealthy
        );
    }

    /**
     * Set a value in the cache
     * @param key - Cache key
     * @param value - Value to cache (will be JSON stringified for Redis)
     * @param ttl - Time to live in seconds (0 = no expiration; omit = 3600s for Redis)
     * @returns boolean indicating success
     */
    async set(key: string, value: any, ttl?: number): Promise<boolean> {
        const effectiveTtl = ttl === 0 ? undefined : ttl;
        this.localCopies.del(key);
        const redisTtl = ttl === 0 ? undefined : (ttl ?? 3600);

        if (this.useRedis()) {
            try {
                const serialized = JSON.stringify(value);
                const success = await redisManager.set(
                    key,
                    serialized,
                    redisTtl
                );

                if (success) {
                    logger.debug(`Set key in Redis: ${key}`);
                    return true;
                }

                // Redis failed, fall through to local cache
                logger.debug(
                    `Redis set failed for key ${key}, falling back to local cache`
                );
            } catch (error) {
                logger.error(`Redis set error for key ${key}:`, error);
                // Fall through to local cache
            }
        }

        // Use local cache as fallback or primary
        const success = localCache.set(key, value, effectiveTtl || 0);
        // if (success) {
        //     logger.debug(`Set key in local cache: ${key}`);
        // }
        return success;
    }

    /**
     * Set a key only if it does not exist yet: SET NX in Redis, so exactly one
     * caller across every node succeeds. When Redis is in use but the command
     * fails, nothing is claimed: claiming in this node's local cache could let
     * another node claim the same key in Redis.
     * @param key - Cache key
     * @param value - Value to cache (will be JSON stringified for Redis)
     * @param ttl - Time to live in seconds, above 0
     * @returns true if this call created the key, false if it already existed
     * or could not be claimed
     */
    async setIfAbsent(key: string, value: any, ttl: number): Promise<boolean> {
        assertClaimTtl(ttl);

        if (this.useRedis()) {
            const created = await redisManager.setIfAbsent(
                key,
                JSON.stringify(value),
                ttl
            );
            if (created === null) {
                logger.warn(`Redis SET NX failed for key ${key}, not claimed`);
                return false;
            }
            return created;
        }

        return localCache.setIfAbsent(key, value, ttl);
    }

    /**
     * Get a value from the cache
     * @param key - Cache key
     * @returns The cached value or undefined if not found
     */
    async get<T = any>(key: string): Promise<T | undefined> {
        if (this.useRedis()) {
            try {
                const value = await redisManager.get(key);

                if (value !== null) {
                    // logger.debug(`Cache hit in Redis: ${key}`);
                    return JSON.parse(value) as T;
                }

                // logger.debug(`Cache miss in Redis: ${key}`);
                return undefined;
            } catch (error) {
                logger.error(`Redis get error for key ${key}:`, error);
                // Fall through to local cache
            }
        }

        // Use local cache as fallback or primary
        const value = localCache.get<T>(key);
        // if (value !== undefined) {
        //     logger.debug(`Cache hit in local cache: ${key}`);
        // } else {
        //     logger.debug(`Cache miss in local cache: ${key}`);
        // }
        return value;
    }

    /**
     * Like get, but a value read from Redis is also kept in this process for
     * localTtlSeconds, so a key read on every request or config rebuild goes
     * to Redis at most once in that time. Only for values that may be up to
     * localTtlSeconds out of date: a set or del on another node is not seen
     * here until the copy expires. Misses are not kept.
     */
    async getLocalFirst<T = any>(
        key: string,
        localTtlSeconds: number
    ): Promise<T | undefined> {
        if (!this.useRedis()) {
            // Already in this process
            return this.get<T>(key);
        }
        const copy = this.localCopies.get<T>(key);
        if (copy !== undefined) {
            return copy;
        }
        const value = await this.get<T>(key);
        if (value !== undefined) {
            this.localCopies.set(key, value, localTtlSeconds);
        }
        return value;
    }

    /**
     * Delete a value from the cache
     * @param key - Cache key or array of keys
     * @returns Number of deleted entries
     */
    async del(key: string | string[]): Promise<number> {
        const keys = Array.isArray(key) ? key : [key];
        this.localCopies.del(keys);
        let deletedCount = 0;

        if (this.useRedis()) {
            try {
                for (const k of keys) {
                    const success = await redisManager.del(k);
                    if (success) {
                        deletedCount++;
                        // logger.debug(`Deleted key from Redis: ${k}`);
                    }
                }

                if (deletedCount === keys.length) {
                    return deletedCount;
                }

                // Some Redis deletes failed, fall through to local cache
                logger.debug(
                    `Some Redis deletes failed, falling back to local cache`
                );
            } catch (error) {
                logger.error(
                    `Redis del error for keys ${keys.join(", ")}:`,
                    error
                );
                // Fall through to local cache
                deletedCount = 0;
            }
        }

        // Use local cache as fallback or primary
        for (const k of keys) {
            const success = localCache.del(k);
            if (success > 0) {
                deletedCount++;
                // logger.debug(`Deleted key from local cache: ${k}`);
            }
        }

        return deletedCount;
    }

    /**
     * Check if a key exists in the cache
     * @param key - Cache key
     * @returns boolean indicating if key exists
     */
    async has(key: string): Promise<boolean> {
        if (this.useRedis()) {
            try {
                const value = await redisManager.get(key);
                return value !== null;
            } catch (error) {
                logger.error(`Redis has error for key ${key}:`, error);
                // Fall through to local cache
            }
        }

        // Use local cache as fallback or primary
        return localCache.has(key);
    }

    /**
     * Like mget, but read from the Redis primary in one MGET rather than from
     * a replica, so it sees every write already made, such as chunks just
     * written by handlers on other nodes. If Redis is in use but the read
     * fails, every key comes back missing instead of being read from this
     * node's local cache, which does not hold what other nodes wrote.
     * @param keys - Array of cache keys
     * @returns Array of values (undefined for missing keys)
     */
    async mgetFromPrimary<T = any>(keys: string[]): Promise<(T | undefined)[]> {
        if (this.useRedis()) {
            const values = await redisManager.mgetFromPrimary(keys);
            if (values === null) {
                return keys.map(() => undefined);
            }
            return values.map((value) =>
                value === null ? undefined : (JSON.parse(value) as T)
            );
        }

        return keys.map((key) => localCache.get<T>(key));
    }

    /**
     * Get multiple values from the cache
     * @param keys - Array of cache keys
     * @returns Array of values (undefined for missing keys)
     */
    async mget<T = any>(keys: string[]): Promise<(T | undefined)[]> {
        if (this.useRedis()) {
            try {
                const results: (T | undefined)[] = [];

                for (const key of keys) {
                    const value = await redisManager.get(key);
                    if (value !== null) {
                        results.push(JSON.parse(value) as T);
                    } else {
                        results.push(undefined);
                    }
                }

                return results;
            } catch (error) {
                logger.error(`Redis mget error:`, error);
                // Fall through to local cache
            }
        }

        // Use local cache as fallback or primary
        return keys.map((key) => localCache.get<T>(key));
    }

    /**
     * Flush all keys from the cache
     */
    async flushAll(): Promise<void> {
        if (this.useRedis()) {
            logger.warn(
                "Adaptive cache flushAll called - Redis flush not implemented, only local cache will be flushed"
            );
        }

        localCache.flushAll();
        this.localCopies.flushAll();
        // logger.debug("Flushed local cache");
    }

    /**
     * Get cache statistics
     * Note: Only returns local cache stats, Redis stats are not included
     */
    getStats() {
        return localCache.getStats();
    }

    /**
     * Get the current cache backend being used
     * @returns "redis" if Redis is available and healthy, "local" otherwise
     */
    getCurrentBackend(): "redis" | "local" {
        return this.useRedis() ? "redis" : "local";
    }

    /**
     * True when Redis is configured but unreachable. Values set now land in
     * this node's memory only, so other nodes cannot see them.
     */
    isSharedBackendDown(): boolean {
        return redisManager.getHealthStatus().isEnabled && !this.useRedis();
    }

    /**
     * Take a key from the cache and delete it
     * @param key - Cache key
     * @returns The value or undefined if not found
     */
    async take<T = any>(key: string): Promise<T | undefined> {
        const value = await this.get<T>(key);
        if (value !== undefined) {
            await this.del(key);
        }
        return value;
    }

    /**
     * Get TTL (time to live) for a key
     * @param key - Cache key
     * @returns TTL in seconds, 0 if no expiration, -1 if key doesn't exist
     */
    getTtl(key: string): number {
        // Note: This only works for local cache, Redis TTL is not supported
        if (this.useRedis()) {
            logger.warn(
                `getTtl called for key ${key} but Redis TTL lookup is not implemented`
            );
        }

        const ttl = localCache.getTtl(key);
        if (ttl === undefined) {
            return -1;
        }
        return Math.max(0, Math.floor((ttl - Date.now()) / 1000));
    }

    /**
     * Get all keys from the cache
     * Note: Only returns local cache keys, Redis keys are not included
     */
    keys(): string[] {
        if (this.useRedis()) {
            logger.warn(
                "keys() called but Redis keys are not included, only local cache keys returned"
            );
        }
        return localCache.keys();
    }
}

// Export singleton instance
export const cache = new AdaptiveCache();
export default cache;

/**
 * Regional adaptive cache backed by the in-cluster Redis instance.
 * Falls back to a local LRU cache when the regional Redis is unavailable.
 * Use this for data that is regional in nature (e.g. status history) so
 * reads are served from the same cluster the user is hitting.
 */
const regionalLocalCache = createLocalCache();

class RegionalAdaptiveCache {
    // Copies of Redis values kept by getLocalFirst
    private readonly localCopies = createLocalCache(LOCAL_COPIES_MAX_KEYS);

    private useRedis(): boolean {
        return (
            regionalRedisManager.isRedisEnabled() &&
            regionalRedisManager.getHealthStatus().isHealthy
        );
    }

    async set(key: string, value: any, ttl?: number): Promise<boolean> {
        const effectiveTtl = ttl === 0 ? undefined : ttl;
        this.localCopies.del(key);
        const redisTtl = ttl === 0 ? undefined : (ttl ?? 3600);

        if (this.useRedis()) {
            try {
                const serialized = JSON.stringify(value);
                const success = await regionalRedisManager.set(
                    key,
                    serialized,
                    redisTtl
                );
                if (success) {
                    // logger.debug(`[regional] Set key in Redis: ${key}`);
                    return true;
                }
            } catch (error) {
                logger.error(
                    `[regional] Redis set error for key ${key}:`,
                    error
                );
            }
        }

        const success = regionalLocalCache.set(key, value, effectiveTtl || 0);
        // if (success) logger.debug(`[regional] Set key in local cache: ${key}`);
        return success;
    }

    async get<T = any>(key: string): Promise<T | undefined> {
        if (this.useRedis()) {
            try {
                const value = await regionalRedisManager.get(key);
                if (value !== null) {
                    // logger.debug(`[regional] Cache hit in Redis: ${key}`);
                    return JSON.parse(value) as T;
                }
                // logger.debug(`[regional] Cache miss in Redis: ${key}`);
                return undefined;
            } catch (error) {
                logger.error(
                    `[regional] Redis get error for key ${key}:`,
                    error
                );
            }
        }

        const value = regionalLocalCache.get<T>(key);
        // if (value !== undefined) {
        //     logger.debug(`[regional] Cache hit in local cache: ${key}`);
        // } else {
        //     logger.debug(`[regional] Cache miss in local cache: ${key}`);
        // }
        return value;
    }

    /**
     * Like get, but a value read from Redis is also kept in this process for
     * localTtlSeconds, so a key read on every request or config rebuild goes
     * to Redis at most once in that time. Only for values that may be up to
     * localTtlSeconds out of date: a set or del on another node is not seen
     * here until the copy expires. Misses are not kept.
     */
    async getLocalFirst<T = any>(
        key: string,
        localTtlSeconds: number
    ): Promise<T | undefined> {
        if (!this.useRedis()) {
            // Already in this process
            return this.get<T>(key);
        }
        const copy = this.localCopies.get<T>(key);
        if (copy !== undefined) {
            return copy;
        }
        const value = await this.get<T>(key);
        if (value !== undefined) {
            this.localCopies.set(key, value, localTtlSeconds);
        }
        return value;
    }

    async del(key: string | string[]): Promise<number> {
        const keys = Array.isArray(key) ? key : [key];
        this.localCopies.del(keys);
        let deletedCount = 0;

        if (this.useRedis()) {
            try {
                for (const k of keys) {
                    const success = await regionalRedisManager.del(k);
                    if (success) {
                        deletedCount++;
                        // logger.debug(`[regional] Deleted key from Redis: ${k}`);
                    }
                }
                if (deletedCount === keys.length) return deletedCount;
                deletedCount = 0;
            } catch (error) {
                logger.error(`[regional] Redis del error:`, error);
                deletedCount = 0;
            }
        }

        for (const k of keys) {
            const count = regionalLocalCache.del(k);
            if (count > 0) {
                deletedCount++;
                // logger.debug(`[regional] Deleted key from local cache: ${k}`);
            }
        }
        return deletedCount;
    }

    async has(key: string): Promise<boolean> {
        if (this.useRedis()) {
            try {
                const value = await regionalRedisManager.get(key);
                return value !== null;
            } catch (error) {
                logger.error(
                    `[regional] Redis has error for key ${key}:`,
                    error
                );
            }
        }
        return regionalLocalCache.has(key);
    }

    /**
     * Returns keys matching the given prefix from whichever backend is active.
     * Redis uses a KEYS scan; local cache filters in-memory keys.
     */
    async keysWithPrefix(prefix: string): Promise<string[]> {
        if (this.useRedis()) {
            try {
                return await regionalRedisManager.keys(`${prefix}*`);
            } catch (error) {
                logger.error(`[regional] Redis keys error:`, error);
            }
        }
        return regionalLocalCache.keys().filter((k) => k.startsWith(prefix));
    }

    getCurrentBackend(): "redis" | "local" {
        return this.useRedis() ? "redis" : "local";
    }
}

export const regionalCache = new RegionalAdaptiveCache();
