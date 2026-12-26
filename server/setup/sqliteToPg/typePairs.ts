import { columnKey, type Catalog, type ColumnKind } from "./types";

// Drizzle column classes, "PostgreSQL>SQLite", and how a value is converted.
const TYPE_PAIRS: Record<string, ColumnKind> = {
    "PgVarchar>SQLiteText": "text",
    "PgText>SQLiteText": "text",
    "PgInteger>SQLiteInteger": "int4",
    "PgSerial>SQLiteInteger": "int4",
    "PgBigInt53>SQLiteInteger": "int8",
    "PgBigSerial53>SQLiteInteger": "int8",
    "PgBoolean>SQLiteBoolean": "bool",
    "PgReal>SQLiteReal": "real",
    "PgReal>SQLiteInteger": "real"
};

export function resolveKind(
    pgType: string,
    sqliteType: string
): ColumnKind | undefined {
    return TYPE_PAIRS[`${pgType}>${sqliteType}`];
}

export function unmappedPair(pgType: string, sqliteType: string): string {
    return `pair ${pgType} -> ${sqliteType} has no mapping`;
}

// Takes the Drizzle catalogs: live catalogs name database types instead.
export function columnKinds(
    pg: Catalog,
    sqlite: Catalog
): Map<string, ColumnKind> {
    const kinds = new Map<string, ColumnKind>();
    for (const table of pg.values()) {
        const other = sqlite.get(table.name);
        for (const column of table.columns) {
            const match = other?.columns.find(
                ({ name }) => name === column.name
            );
            if (!match) {
                continue;
            }
            const kind = resolveKind(column.type, match.type);
            if (!kind) {
                throw new Error(
                    `${table.name}.${column.name}: ${unmappedPair(column.type, match.type)}`
                );
            }
            kinds.set(columnKey(table.name, column.name), kind);
        }
    }
    return kinds;
}
