// Kept free of config/db imports so it can be unit tested without the
// config <-> logger import cycle that TraefikConfigManager pulls in.

import { createHash } from "crypto";
import * as path from "path";

/**
 * Splitting the router config into several files lets Traefik decode only
 * the files that changed (with the file provider cache in our Traefik
 * build), instead of the whole config on every change. An entry's chunk
 * comes from a hash of its name, so it stays in the same file across
 * cycles and an edit to one resource rewrites only a few files.
 */
export const MAX_ROUTER_CONFIG_CHUNKS = 999;

type ConfigObject = Record<string, any>;

function isPlainObject(value: unknown): value is ConfigObject {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function routerConfigChunkIndex(name: string, chunks: number): number {
    const digest = createHash("sha1").update(name).digest();
    return digest.readUInt32BE(0) % chunks;
}

/**
 * The path of a chunk, next to the single file: router_config.yml becomes
 * router_config_000.yml, router_config_001.yml and so on.
 */
export function routerConfigChunkPath(basePath: string, index: number): string {
    const ext = path.extname(basePath);
    const stem = basePath.slice(0, basePath.length - ext.length);
    return `${stem}_${String(index).padStart(3, "0")}${ext}`;
}

/**
 * Whether a file in the router config's directory is the single router
 * config file or one of its chunks, in any chunk layout.
 */
export function isRouterConfigFile(
    basePath: string,
    fileName: string
): boolean {
    const ext = path.extname(basePath);
    const stem = path.basename(basePath, ext);
    if (fileName === `${stem}${ext}`) return true;
    if (!fileName.startsWith(`${stem}_`) || !fileName.endsWith(ext)) {
        return false;
    }
    const index = fileName.slice(stem.length + 1, fileName.length - ext.length);
    return /^\d{3}$/.test(index);
}

/**
 * Split a Traefik dynamic config into chunks. Every named entry
 * (http.routers.x, tcp.services.y, tls.options.z, ...) goes to the chunk
 * picked by its name, and entries are sorted by name so a chunk's content
 * doesn't change when the database returns rows in another order. Values
 * that aren't maps of named entries go to the first chunk. Traefik merges
 * the files back together, and since every name is in exactly one file
 * there are no duplicates.
 */
export function splitRouterConfig(
    traefikConfig: ConfigObject | null | undefined,
    chunks: number
): ConfigObject[] {
    const result: ConfigObject[] = Array.from({ length: chunks }, () => ({}));

    for (const [section, sectionValue] of Object.entries(traefikConfig ?? {})) {
        if (!isPlainObject(sectionValue)) {
            result[0][section] = sectionValue;
            continue;
        }

        for (const [kind, entries] of Object.entries(sectionValue)) {
            if (!isPlainObject(entries)) {
                result[0][section] ??= {};
                result[0][section][kind] = entries;
                continue;
            }

            for (const name of Object.keys(entries).sort()) {
                const chunk = result[routerConfigChunkIndex(name, chunks)];
                chunk[section] ??= {};
                chunk[section][kind] ??= {};
                chunk[section][kind][name] = entries[name];
            }
        }
    }

    return result;
}
