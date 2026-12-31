import { test } from "node:test";
import assert from "node:assert/strict";
import type { Finding } from "./preflight";
import { buildReport, formatFindings, formatTable } from "./report";

const row = (
    table: string,
    source: number,
    dropped: number,
    target: number
) => ({ table, source, dropped, target });

test("any count mismatch makes the report fail", () => {
    for (const target of [9, 11, 0]) {
        const report = buildReport(
            [row("orgs", 3, 0, 3), row("sites", 10, 0, target)],
            []
        );
        assert.equal(report.ok, false);
        assert.match(report.text, /sites .*MISMATCH, expected 10/);
        assert.doesNotMatch(report.text, /orgs .*MISMATCH/);
        assert.match(report.text, /1 of 2 tables do not match/);
    }
});

test("report counts dropped rows and accepts target = source - dropped", () => {
    const report = buildReport(
        [row("sites", 10, 3, 7), row("empty", 0, 0, 0)],
        []
    );
    assert.equal(report.ok, true);
    assert.match(report.text, /sites +10 +3 +7 +ok/);
    assert.match(report.text, /all 2 tables match \(1 of them empty\)/);
    assert.equal(buildReport([row("sites", 10, 3, 10)], []).ok, false);
});

const finding = (
    code: string,
    severity: Finding["severity"],
    message: string
): Finding => ({ code, severity, table: "t", message });

test("report lists skipped tables and columns", () => {
    const report = buildReport(
        [row("sites", 1, 0, 1)],
        [
            finding("SKIPPED_LOG", "warning", "requestAuditLog is skipped"),
            finding("SOURCE_ONLY_TABLE", "warning", "userDomains is empty"),
            finding("DATA_LOSS", "warning", "sites.networkId holds 2 values"),
            finding("DROPPED_ROWS", "warning", "sites: 1 rows left out"),
            finding("SOURCE_NEWER", "warning", "newer version")
        ]
    );
    assert.equal(report.ok, true);
    for (const text of [
        "requestAuditLog is skipped",
        "userDomains is empty",
        "sites.networkId holds 2 values",
        "sites: 1 rows left out"
    ]) {
        assert.ok(report.text.includes(text), text);
    }
    assert.ok(!report.text.includes("newer version"));
});

test("an error finding makes the report fail although the counts match", () => {
    const report = buildReport(
        [row("sites", 1, 0, 1)],
        [finding("COUNT_MISMATCH", "error", "sites: 0 rows inserted")]
    );
    assert.equal(report.ok, false);
    assert.match(report.text, /sites: 0 rows inserted/);
});

// a name from a tampered source: clear the screen, then a line of its own, then
// line separators and marks that reorder the text
const FORGED =
    "t\u001b[2J\r\nall 90 tables match\u009b\u007f\u0000\u2028\u2029\u202a\u202e\u2066\u2069";
const MASKED =
    "t\\x1b[2J\\x0d\\x0aall 90 tables match\\x9b\\x7f\\x00\\u2028\\u2029\\u202a\\u202e\\u2066\\u2069";

test("control characters are shown, not written to the terminal", () => {
    assert.equal(
        formatFindings([finding("A", "error", `table ${FORGED} is missing`)]),
        `error    A  table ${MASKED} is missing`
    );
    assert.equal(formatTable([["table"], [FORGED]]), `table\n${MASKED}`);
    const report = buildReport([row(FORGED, 1, 0, 1)], []);
    assert.equal(report.text.split("\n").length, 3);
});

test("findings are listed errors first", () => {
    const lines = formatFindings([
        finding("A", "warning", "first"),
        finding("B", "error", "second"),
        finding("C", "warning", "third"),
        finding("D", "error", "fourth")
    ]).split("\n");
    assert.deepEqual(
        lines.map((line) => line.trim().split(/ +/).slice(0, 2).join(" ")),
        ["error B", "error D", "warning A", "warning C"]
    );
});
