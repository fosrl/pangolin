// The text a run ends with: what was recounted and what was left out.
import type { Finding } from "./preflight";

export type CountRow = {
    table: string;
    source: number;
    dropped: number;
    target: number;
};

// warnings that mean data of the source is not in the target
const LEFT_OUT = [
    "DATA_LOSS",
    "DROPPED_ROWS",
    "SKIPPED_LOG",
    "SOURCE_ONLY_COLUMN",
    "SOURCE_ONLY_TABLE"
];

// C0, DEL and C1: a terminal acts on them. The line and paragraph separators
// start a line in a viewer, the direction marks reorder what follows.
const CONTROL =
    /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

// Names come from the source file. Shown as \xNN or \uNNNN, one in a name
// cannot move the cursor or start a line of its own.
export function printable(text: string): string {
    return text.replace(CONTROL, (character) => {
        const code = character.charCodeAt(0);
        const digits = code.toString(16);
        return code > 0xff ? `\\u${digits}` : `\\x${digits.padStart(2, "0")}`;
    });
}

// Errors first, otherwise in the order they were found.
export function formatFindings(findings: Finding[]): string {
    return [...findings]
        .sort(
            (left, right) =>
                Number(left.severity !== "error") -
                Number(right.severity !== "error")
        )
        .map(
            ({ severity, code, message }) =>
                `${severity.padEnd(7)}  ${code}  ${printable(message)}`
        )
        .join("\n");
}

// Columns padded to the widest cell, numbers to the right.
export function formatTable(cells: (string | number)[][]): string {
    const rows = cells.map((row) =>
        row.map((cell) => (typeof cell === "number" ? cell : printable(cell)))
    );
    const widths = rows[0].map((_, column) =>
        Math.max(...rows.map((row) => String(row[column] ?? "").length))
    );
    return rows
        .map((row) =>
            row
                .map((cell, column) =>
                    typeof cell === "number" || column > 0
                        ? String(cell).padStart(widths[column])
                        : cell.padEnd(widths[column])
                )
                .join("  ")
                .trimEnd()
        )
        .join("\n");
}

export function buildReport(
    rows: CountRow[],
    findings: Finding[]
): { text: string; ok: boolean } {
    const expected = ({ source, dropped }: CountRow) => source - dropped;
    const wrong = rows.filter((row) => row.target !== expected(row));
    const listed = rows.filter(
        (row) =>
            row.source > 0 || row.target > 0 || row.target !== expected(row)
    );
    const lines: string[] = [];
    if (listed.length > 0) {
        lines.push(
            formatTable([
                ["table", "source", "dropped", "target", ""],
                ...listed.map((row) => [
                    row.table,
                    row.source,
                    row.dropped,
                    row.target,
                    row.target === expected(row)
                        ? "ok"
                        : `MISMATCH, expected ${expected(row)}`
                ])
            ])
        );
    }
    lines.push(
        wrong.length > 0
            ? `${wrong.length} of ${rows.length} tables do not match`
            : `all ${rows.length} tables match (${rows.length - listed.length} of them empty)`
    );
    const errors = findings.filter(({ severity }) => severity === "error");
    const notable = findings.filter(
        ({ severity, code }) => severity === "error" || LEFT_OUT.includes(code)
    );
    if (notable.length > 0) {
        lines.push("errors and data left out:", formatFindings(notable));
    }
    return {
        text: lines.join("\n"),
        ok: wrong.length === 0 && errors.length === 0
    };
}
