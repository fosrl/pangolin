/**
 * What matchTargets needs to know about one blueprint target: its name, if
 * any, and the site it resolves to (undefined when that is not known). null
 * stands for a null or empty entry.
 */
export type TargetMatchKey = { name?: string; siteId?: number } | null;

/**
 * Pairs a resource's blueprint targets with its existing target rows.
 *
 * A named target matches the row with the same name on the same site, so two
 * sites that add a target of the same name to one resource (e.g. identical
 * Kubernetes clusters for HA) each keep their own row. Every other target is
 * matched by position among the unnamed rows, which is how all targets were
 * matched before they had names. A named target without a row of that name
 * takes the next unnamed row if that row is on its site, so naming existing
 * targets updates them in place instead of replacing them. A null entry
 * keeps the row at its position untouched.
 *
 * Returns the row for each blueprint target (undefined: create one) and the
 * rows no target claimed, which the caller deletes.
 */
export function matchTargets<
    Row extends { name: string | null; siteId: number }
>(
    incoming: readonly TargetMatchKey[],
    existing: readonly Row[]
): { matches: (Row | undefined)[]; unmatched: Row[] } {
    const key = (siteId: number, name: string) => `${siteId}\0${name}`;
    const byName = new Map<string, Row>();
    const unnamed: Row[] = [];
    for (const row of existing) {
        if (row.name == null) {
            unnamed.push(row);
        } else {
            byName.set(key(row.siteId, row.name), row);
        }
    }

    const claimed = new Set<Row>();
    const matches = incoming.map((target) => {
        const row =
            target?.name && target.siteId !== undefined
                ? byName.get(key(target.siteId, target.name))
                : undefined;
        if (row) {
            claimed.add(row);
        }
        return row;
    });

    let next = 0;
    incoming.forEach((target, index) => {
        if (matches[index] || next >= unnamed.length) {
            return;
        }
        const row = unnamed[next];
        if (target?.name && row.siteId !== target.siteId) {
            // Leave another site's unnamed row to the targets that match it
            // by position; this named target gets a new row.
            return;
        }
        next++;
        claimed.add(row);
        if (target) {
            matches[index] = row;
        }
    });

    return {
        matches,
        unmatched: existing.filter((row) => !claimed.has(row))
    };
}
