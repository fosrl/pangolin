import { createHash } from "crypto";
import axios from "axios";
import { z } from "zod";
// logger first: it loads config, which importing config directly would do in
// the middle of an import cycle (config -> db -> ... -> logger -> config).
import logger from "@server/logger";
import config from "@server/lib/config";
import { parseDomains } from "./parse";
import {
    DNS_BLOCK_CATEGORIES,
    type BlocklistSource,
    type DnsBlockCategory
} from "./categories";

// How often the background timer runs. Each run retries lists that could not
// be downloaded yet; the full update check only happens when it is due.
const TICK_MS = 60_000;
// How long to wait before downloading a list again after a failed attempt, so
// an unreachable API doesn't slow down every device that connects. A 429 from
// the API's rate limit waits for its Retry-After instead, when that is longer.
const RETRY_AFTER_FAILURE_MS = 5 * 60 * 1000;
const MAX_RETRY_AFTER_MS = 6 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30_000;

const EMPTY: ReadonlySet<string> = new Set();

/** How long to wait after a failed download before trying it again. */
function retryDelayMs(error: any): number {
    if (error?.response?.status === 429) {
        const seconds = Number(error.response.headers?.["retry-after"]);
        if (Number.isFinite(seconds) && seconds > 0) {
            return Math.min(
                Math.max(seconds * 1000, RETRY_AFTER_FAILURE_MS),
                MAX_RETRY_AFTER_MS
            );
        }
    }
    return RETRY_AFTER_FAILURE_MS;
}

type LoadedList = { version: string; domains: Set<string> };
type IndexEntry = { version: string; count: number };

const indexResponseSchema = z.object({
    data: z.object({
        categories: z.record(
            z.string(),
            z.object({ version: z.string(), count: z.number() })
        )
    })
});

/**
 * Downloads the category lists from the Fossorial API and keeps them in
 * memory. The ads list is downloaded when the server starts, since nearly
 * every install that blocks anything blocks ads. Other lists are downloaded
 * the first time they are asked for, so an install that never uses a category
 * never downloads it. The lists in use are checked for updates in the
 * background (see `start`).
 *
 * The API serves:
 *   GET <url>             { data: { categories: { <id>: { version, count } } } }
 *   GET <url>/<category>  the domains, one per line, with the version as ETag
 */
export class ApiBlocklistSource implements BlocklistSource {
    private lists = new Map<DnsBlockCategory, LoadedList>();
    private index: Partial<Record<DnsBlockCategory, IndexEntry>> | null = null;
    // Categories that have been asked for, and so are kept up to date.
    private inUse = new Set<DnsBlockCategory>();
    // Downloads in progress, and when a failed one may be tried again, by
    // category or "index".
    private pending = new Map<string, Promise<void>>();
    private retryAt = new Map<string, number>();
    private nextRefreshAt = 0;
    private timer: NodeJS.Timeout | null = null;

    constructor(private readonly urlOverride?: string) {}

    private get url(): string {
        const url =
            this.urlOverride ??
            config.getRawConfig().dns_blocklists.upstream_url;
        return url.replace(/\/+$/, "");
    }

    async getCategoryDomains(
        category: DnsBlockCategory
    ): Promise<ReadonlySet<string>> {
        this.inUse.add(category);
        if (!this.lists.has(category)) {
            await this.download(category, () => this.loadList(category));
        }
        return this.lists.get(category)?.domains ?? EMPTY;
    }

    async getCategoryCount(category: DnsBlockCategory): Promise<number> {
        const loaded = this.lists.get(category);
        if (loaded) return loaded.domains.size;
        if (!this.index) {
            await this.download("index", () => this.loadIndex());
        }
        return this.index?.[category]?.count ?? 0;
    }

    async getVersion(): Promise<string> {
        return DNS_BLOCK_CATEGORIES.map(
            (c) => `${c}=${this.lists.get(c)?.version ?? ""}`
        ).join(",");
    }

    start(): void {
        if (this.timer) return;
        // In the background: devices that connect meanwhile wait for this
        // same download instead of starting their own.
        void this.getCategoryDomains("ads");
        this.nextRefreshAt = Date.now() + this.refreshDelayMs();
        this.timer = setInterval(() => {
            this.tick().catch((error) =>
                logger.warn("DNS blocklist update failed:", error)
            );
        }, TICK_MS);
        this.timer.unref();
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
    }

    /**
     * Retries lists that could not be downloaded yet and, when an update
     * check is due, asks for every list in use again. Unchanged lists answer
     * 304, so a check costs a few small requests.
     */
    async tick(force = false): Promise<void> {
        const due = force || Date.now() >= this.nextRefreshAt;
        if (due) {
            this.nextRefreshAt = Date.now() + this.refreshDelayMs();
            await this.download("index", () => this.loadIndex(), force);
        }
        for (const category of this.inUse) {
            if (due || !this.lists.has(category)) {
                await this.download(
                    category,
                    () => this.loadList(category),
                    force
                );
            }
        }
    }

    // Jittered so that many self-hosted instances don't all ask the API at
    // the same moment.
    private refreshDelayMs(): number {
        const { refresh_interval_min_hours, refresh_interval_max_hours } =
            config.getRawConfig().dns_blocklists;
        const minMs = refresh_interval_min_hours * 60 * 60 * 1000;
        const maxMs = refresh_interval_max_hours * 60 * 60 * 1000;
        return minMs + Math.random() * Math.max(0, maxMs - minMs);
    }

    /**
     * Runs a download unless the same one is already running (then waits for
     * it) or failed recently. Never rejects: on failure whatever was loaded
     * before stays in use.
     */
    private download(
        key: string,
        load: () => Promise<void>,
        ignoreBackoff = false
    ): Promise<void> {
        const running = this.pending.get(key);
        if (running) return running;

        const retryAt = this.retryAt.get(key);
        if (!ignoreBackoff && retryAt !== undefined && Date.now() < retryAt) {
            return Promise.resolve();
        }

        const promise = load()
            .then(
                () => {
                    this.retryAt.delete(key);
                },
                (error: any) => {
                    this.retryAt.set(key, Date.now() + retryDelayMs(error));
                    logger.warn(
                        `Failed to download DNS blocklist ${key} from ${this.url}: ${error?.message ?? error}`
                    );
                }
            )
            .finally(() => {
                this.pending.delete(key);
            });
        this.pending.set(key, promise);
        return promise;
    }

    private async loadList(category: DnsBlockCategory): Promise<void> {
        const current = this.lists.get(category);
        const res = await axios.get<string>(`${this.url}/${category}`, {
            timeout: REQUEST_TIMEOUT_MS,
            responseType: "text",
            headers: current
                ? { "If-None-Match": `"${current.version}"` }
                : undefined,
            validateStatus: (status) => status === 200 || status === 304
        });
        if (res.status === 304) return;

        const etag = res.headers["etag"];
        const version =
            typeof etag === "string" && etag
                ? etag.replace(/^W\//, "").replace(/"/g, "")
                : createHash("sha256")
                      .update(res.data)
                      .digest("hex")
                      .slice(0, 16);
        if (current?.version === version) return;

        const domains = parseDomains(res.data);
        this.lists.set(category, { version, domains });
        logger.debug(
            `Loaded ${domains.size} domains for DNS block category ${category}`
        );
    }

    private async loadIndex(): Promise<void> {
        const res = await axios.get(this.url, { timeout: REQUEST_TIMEOUT_MS });
        const parsed = indexResponseSchema.safeParse(res.data);
        if (!parsed.success) {
            throw new Error(`invalid response: ${parsed.error.message}`);
        }
        const index: Partial<Record<DnsBlockCategory, IndexEntry>> = {};
        for (const category of DNS_BLOCK_CATEGORIES) {
            const entry = parsed.data.data.categories[category];
            if (entry) index[category] = entry;
        }
        this.index = index;
    }
}
