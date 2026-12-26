// Orders tables so that every referenced table is copied before the tables
// that point to it.
import type { Catalog } from "./types";

export function topologicalOrder(catalog: Catalog): string[] {
    const ordered = new Set<string>();
    const path: string[] = [];

    function visit(name: string) {
        if (ordered.has(name)) {
            return;
        }
        if (path.includes(name)) {
            const cycle = [...path.slice(path.indexOf(name)), name];
            throw new Error(`foreign key cycle: ${cycle.join(" -> ")}`);
        }
        path.push(name);
        const parents = catalog
            .get(name)!
            .foreignKeys.map((foreignKey) => foreignKey.refTable)
            .sort();
        for (const parent of parents) {
            if (!catalog.has(parent)) {
                throw new Error(`${name} references unknown table ${parent}`);
            }
            visit(parent);
        }
        path.pop();
        ordered.add(name);
    }

    [...catalog.keys()].sort().forEach(visit);
    return [...ordered];
}
