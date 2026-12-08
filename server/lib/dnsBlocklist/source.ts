import config from "@server/lib/config";
import { ApiBlocklistSource } from "./apiSource";
import { FileBlocklistSource } from "./fileSource";
import type { BlocklistSource } from "./categories";

export {
    DNS_BLOCK_CATEGORIES,
    isDnsBlockCategory,
    categoryShowsBlockPage
} from "./categories";
export type { DnsBlockCategory, BlocklistSource } from "./categories";
export { ApiBlocklistSource } from "./apiSource";
export { FileBlocklistSource } from "./fileSource";
export { normalizeDomain, parseDomains } from "./parse";

let source: BlocklistSource | null = null;

/**
 * The lists come from the Fossorial API unless `dns_blocklists.path` points at
 * a local directory.
 */
export function getBlocklistSource(): BlocklistSource {
    if (!source) {
        const dir = config.getRawConfig().dns_blocklists.path;
        source = dir ? new FileBlocklistSource(dir) : new ApiBlocklistSource();
    }
    return source;
}

/** Replaces the source, for tests. */
export function setBlocklistSource(next: BlocklistSource): void {
    source = next;
}
