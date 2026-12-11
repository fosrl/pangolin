/**
 * Pairs a resource's blueprint targets with its existing target rows.
 *
 * A named target matches the row with the same name. Every other target is
 * matched by position among the unnamed rows, which is how all targets were
 * matched before they had names. A named target without a row of that name
 * takes the next unnamed row too, so naming existing targets updates them in
 * place instead of replacing them. A null or empty entry keeps the row at its
 * position untouched.
 *
 * Returns the row for each blueprint target (undefined: create one) and the
 * rows no target claimed, which the caller deletes.
 */
export function matchTargets<Row extends { name: string | null }>(
    incoming: readonly ({ name?: string } | null | undefined)[],
    existing: readonly Row[]
): { matches: (Row | undefined)[]; unmatched: Row[] } {
    const byName = new Map<string, Row>();
    const unnamed: Row[] = [];
    for (const row of existing) {
        if (row.name == null) {
            unnamed.push(row);
        } else {
            byName.set(row.name, row);
        }
    }

    const claimed = new Set<Row>();
    const matches = incoming.map((target) => {
        const row = target?.name ? byName.get(target.name) : undefined;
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
        const row = unnamed[next++];
        claimed.add(row);
        if (target && Object.keys(target).length > 0) {
            matches[index] = row;
        }
    });

    return {
        matches,
        unmatched: existing.filter((row) => !claimed.has(row))
    };
}
