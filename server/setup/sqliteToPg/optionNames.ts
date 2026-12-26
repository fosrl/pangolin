// --skip-table and --accept-loss have to name something in the source, or a
// mistyped name would pass as if it had been honoured.
import type { Finding } from "./preflight";
import type { Catalog, TableMeta } from "./types";

// sources are the tables of the source without the ones that are never copied.
export function checkOptionNames(
    sources: TableMeta[],
    target: Catalog,
    skipTables: string[],
    acceptLoss: string[]
): Finding[] {
    const tables = new Set(sources.map((table) => table.name));
    // what --accept-loss can name: tables and columns only the source has. A
    // name with a dot is left out, it could be read either way.
    const sourceOnly = new Set<string>();
    const plain = (name: string) => !name.includes(".");
    for (const source of sources) {
        const other = target.get(source.name);
        if (!other) {
            if (plain(source.name)) {
                sourceOnly.add(source.name);
            }
            continue;
        }
        const names = new Set(other.columns.map((column) => column.name));
        for (const { name } of source.columns) {
            if (!names.has(name) && plain(source.name) && plain(name)) {
                sourceOnly.add(`${source.name}.${name}`);
            }
        }
    }

    function unknown(
        option: string,
        names: string[],
        known: Set<string>
    ): Finding[] {
        return [...new Set(names)]
            .filter((name) => !known.has(name))
            .map((name) => {
                const [table, ...column] = name.split(".");
                return {
                    code: "UNKNOWN_OPTION_NAME",
                    severity: "error",
                    table,
                    ...(column.length > 0 && { column: column.join(".") }),
                    message: `${option} ${name} matches nothing in the source`
                };
            });
    }

    return [
        ...unknown("--skip-table", skipTables, tables),
        ...unknown("--accept-loss", acceptLoss, sourceOnly)
    ];
}
