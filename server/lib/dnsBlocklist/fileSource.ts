import fs from "fs/promises";
import path from "path";
import logger from "@server/logger";
import { parseDomains } from "./parse";
import {
    DNS_BLOCK_CATEGORIES,
    type BlocklistSource,
    type DnsBlockCategory
} from "./categories";

// File layout, mirroring the layout the lists are published in:
//   <dir>/hosts                       base list, the "ads" category
//   <dir>/alternates/<name>/hosts     base list plus one extra category
// An alternates file contains the base list too, so a category is that file
// minus the base list.
const CATEGORY_DIRS: Record<Exclude<DnsBlockCategory, "ads">, string> = {
    fakenews: "fakenews",
    gambling: "gambling",
    adult: "porn",
    social: "social"
};

type CachedSet = { mtimeMs: number; domains: Set<string> };

/**
 * Reads the lists from a local directory, for installs that can't reach the
 * API or want to pin their own lists. Files are re-read when they change.
 */
export class FileBlocklistSource implements BlocklistSource {
    private fileCache = new Map<string, CachedSet>();
    private categoryCache = new Map<
        DnsBlockCategory,
        { key: string; domains: Set<string> }
    >();

    constructor(private readonly dir: string) {}

    private basePath(): string {
        return path.join(this.dir, "hosts");
    }

    private categoryPath(category: DnsBlockCategory): string {
        if (category === "ads") return this.basePath();
        return path.join(
            this.dir,
            "alternates",
            CATEGORY_DIRS[category],
            "hosts"
        );
    }

    private async mtime(file: string): Promise<number | null> {
        try {
            return (await fs.stat(file)).mtimeMs;
        } catch {
            return null;
        }
    }

    private async readFile(file: string): Promise<Set<string>> {
        const mtimeMs = await this.mtime(file);
        if (mtimeMs === null) return new Set();

        const cached = this.fileCache.get(file);
        if (cached && cached.mtimeMs === mtimeMs) return cached.domains;

        const domains = parseDomains(await fs.readFile(file, "utf-8"));
        this.fileCache.set(file, { mtimeMs, domains });
        logger.info(
            `Loaded ${domains.size} domains from blocklist file ${file}`
        );
        return domains;
    }

    async getCategoryDomains(
        category: DnsBlockCategory
    ): Promise<ReadonlySet<string>> {
        const file = this.categoryPath(category);
        const baseFile = this.basePath();
        const key =
            category === "ads"
                ? `${await this.mtime(file)}`
                : `${await this.mtime(file)}:${await this.mtime(baseFile)}`;

        const cached = this.categoryCache.get(category);
        if (cached && cached.key === key) return cached.domains;

        let domains: Set<string>;
        try {
            const all = await this.readFile(file);
            if (category === "ads") {
                domains = new Set(all);
            } else {
                const base = await this.readFile(baseFile);
                domains = new Set();
                for (const d of all) {
                    if (!base.has(d)) domains.add(d);
                }
            }
        } catch (error) {
            logger.error(
                `Failed to read DNS blocklist for category ${category}:`,
                error
            );
            return cached?.domains ?? new Set();
        }

        this.categoryCache.set(category, { key, domains });
        return domains;
    }

    async getCategoryCount(category: DnsBlockCategory): Promise<number> {
        return (await this.getCategoryDomains(category)).size;
    }

    async getVersion(): Promise<string> {
        const parts: string[] = [];
        for (const category of DNS_BLOCK_CATEGORIES) {
            parts.push(
                `${category}=${await this.mtime(this.categoryPath(category))}`
            );
        }
        return parts.join(",");
    }
}
