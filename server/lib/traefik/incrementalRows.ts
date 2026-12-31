/**
 * Keeps the rows of a large query in memory and re-reads only the ones that
 * changed. The database first returns a hash per target, and nothing at all
 * when the whole list of hashes is the same as last time; then the rows of
 * the targets whose hash differs are read.
 *
 * Kept free of config/db imports so it can be unit tested on its own.
 */

export type HashedRow = {
    targetId: number;
    priority: number | null;
    rowHash: string;
};

export type RowHashList = {
    fingerprint: string;
    /** "targetId:hash,targetId:hash", or null when the list is unchanged */
    text: string | null;
};

// Reading everything is cheaper than naming this many targets
const MAX_TARGETS_PER_READ = 500;

type Entry<Row> = { hash: string; rows: Row[] };

// A target can have more than one row (one per health check), so its hash is
// the hashes of all of them, in a fixed order.
function groupHashes(pairs: Iterable<[number, string]>): Map<number, string> {
    const hashes = new Map<number, string[]>();
    for (const [targetId, hash] of pairs) {
        const list = hashes.get(targetId);
        if (list) list.push(hash);
        else hashes.set(targetId, [hash]);
    }
    return new Map(
        [...hashes].map(([targetId, list]) => [targetId, list.sort().join("+")])
    );
}

export function parseRowHashes(text: string): Map<number, string> {
    if (!text) return new Map();
    return groupHashes(
        text.split(",").map((entry): [number, string] => {
            const separator = entry.indexOf(":");
            return [
                Number(entry.slice(0, separator)),
                entry.slice(separator + 1)
            ];
        })
    );
}

/** The order the query asks for: priority descending (nulls first), id. */
function compareRows(a: HashedRow, b: HashedRow): number {
    const left = a.priority ?? Infinity;
    const right = b.priority ?? Infinity;
    if (left !== right) return left > right ? -1 : 1;
    if (a.targetId !== b.targetId) return a.targetId - b.targetId;
    return a.rowHash < b.rowHash ? -1 : a.rowHash > b.rowHash ? 1 : 0;
}

export class IncrementalRows<Row extends HashedRow> {
    private fingerprint: string | undefined;
    private entries = new Map<number, Entry<Row>>();

    constructor(
        private readonly readHashes: (
            known: string | undefined
        ) => Promise<RowHashList>,
        /** Rows of these targets, or of all of them for null */
        private readonly readRows: (
            targetIds: number[] | null
        ) => Promise<Row[]>
    ) {}

    async read(): Promise<Row[]> {
        const list = await this.readHashes(this.fingerprint);
        if (list.text !== null) {
            await this.update(list.fingerprint, parseRowHashes(list.text));
        }
        return [...this.entries.values()]
            .flatMap((entry) => entry.rows)
            .sort(compareRows);
    }

    private async update(
        fingerprint: string,
        wanted: Map<number, string>
    ): Promise<void> {
        const current = this.entries;
        const changed = [...wanted]
            .filter(([targetId, hash]) => current.get(targetId)?.hash !== hash)
            .map(([targetId]) => targetId);

        const readAll = changed.length > MAX_TARGETS_PER_READ;
        const rows =
            changed.length > 0
                ? await this.readRows(readAll ? null : changed)
                : [];

        const rowsByTarget = new Map<number, Row[]>();
        for (const row of rows) {
            const list = rowsByTarget.get(row.targetId);
            if (list) list.push(row);
            else rowsByTarget.set(row.targetId, [row]);
        }
        // The hash each row came with, not the one from the list: the two
        // reads can see different states, or replicas.
        const readHashes = groupHashes(
            rows.map((row): [number, string] => [row.targetId, row.rowHash])
        );

        const next = new Map<number, Entry<Row>>();
        let complete = true;
        for (const [targetId, hash] of wanted) {
            const kept = current.get(targetId);
            if (kept?.hash === hash) {
                next.set(targetId, kept);
                continue;
            }
            const read = rowsByTarget.get(targetId);
            const readHash = readHashes.get(targetId);
            if (read && readHash) {
                next.set(targetId, { hash: readHash, rows: read });
            }
            if (readHash !== hash) complete = false;
        }

        this.entries = next;
        // Not what the list described, so don't let the next read stop at an
        // unchanged list.
        this.fingerprint = complete ? fingerprint : undefined;
    }
}
