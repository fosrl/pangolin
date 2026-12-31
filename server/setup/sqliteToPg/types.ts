export type Dialect = "pg" | "sqlite";

// Key of a column in a map. A dot is legal in an identifier, so "table.column"
// would let a column and a table share one key.
export function columnKey(table: string, column: string): string {
    return JSON.stringify([table, column]);
}

export type ColumnMeta = {
    name: string;
    type: string;
    notNull: boolean;
    hasDefault: boolean;
    autoIncrement: boolean;
    maxLength?: number;
};

export type ForeignKeyMeta = {
    columns: string[];
    refTable: string;
    refColumns: string[];
};

export type UniqueMeta = {
    columns: string[];
    // predicate of a partial unique index
    where?: string;
};

export type TableMeta = {
    name: string;
    columns: ColumnMeta[];
    primaryKey: string[];
    uniques: UniqueMeta[];
    foreignKeys: ForeignKeyMeta[];
    // the columns of every btree index of a live PostgreSQL table
    indexes?: string[][];
};

export type Catalog = Map<string, TableMeta>;

export type ColumnKind = "bool" | "int4" | "int8" | "real" | "text";

// Every code that can stop a migration before it writes. Not listed are the
// warning-only codes and COUNT_MISMATCH, which is found after the copy.
export const ERROR_CODES = [
    // schema fingerprint
    "MISSING_TABLE",
    "MISSING_COLUMN",
    "TYPE_MISMATCH",
    "NOT_NULL_MISMATCH",
    "PRIMARY_KEY_MISMATCH",
    "REQUIRED_COLUMN",
    "UNEXPECTED_UNIQUE",
    // errors in the PostgreSQL target, warnings in the SQLite source
    "EXTRA_TABLE",
    "EXTRA_COLUMN",
    // source file and target database
    "SOURCE_ENCODING",
    "SOURCE_WAL",
    "SOURCE_HOT_JOURNAL",
    "SOURCE_INTEGRITY",
    "SOURCE_WITHOUT_ROWID",
    // versions
    "SOURCE_NEWER",
    "SOURCE_OLDER",
    "SEQUENCE_OUT_OF_RANGE",
    "TARGET_NOT_EMPTY",
    "TARGET_NO_JOURNAL",
    "TARGET_VERSION",
    "SERVER_LOG_VALUES",
    "TRUNCATE_BLOCKED",
    // loss rule
    "DATA_LOSS",
    "DOTTED_NAME",
    "SKIPPED_PARENT",
    "UNKNOWN_OPTION_NAME",
    // data
    "BAD_BOOLEAN",
    "BAD_INT4",
    "BAD_INT8",
    "BAD_REAL",
    "BAD_TEXT",
    "NUL_CHARACTER",
    "INVALID_UTF8",
    "TOO_LONG",
    "NULL_IN_NOT_NULL",
    "DUPLICATE_KEY",
    "ORPHAN",
    "SOURCE_FOREIGN_KEY"
] as const;

export type Difference = {
    kind:
        | "tableOnlyPg"
        | "tableOnlySqlite"
        | "columnOnlyPg"
        | "columnOnlySqlite"
        | "foreignKeyOnlyPg"
        | "foreignKeyOnlySqlite"
        | "uniqueOnlyPg"
        | "uniqueOnlySqlite"
        | "notNull"
        | "primaryKey"
        | "autoIncrement"
        | "typePair";
    table: string;
    column?: string;
    detail?: string;
};
