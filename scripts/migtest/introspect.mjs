// Dump a normalized schema snapshot of a sqlite or postgres database, or
// compare two snapshots.
//
//   node introspect.mjs dump sqlite <path/to/db.sqlite>  > out.json
//   node introspect.mjs dump pg     <postgres-url>       > out.json
//   node introspect.mjs counts sqlite|pg <target>          > counts.tsv
//   node introspect.mjs compare <expected.json> <actual.json>
//
// Normalization ignores things that legitimately differ between a DB built by
// CREATE TABLE and one built by a chain of ALTERs (column order, sqlite
// autoindex numbering) so the diff only shows real schema drift.

import { createRequire } from "module";
import path from "path";
import fs from "fs";

const REPO = process.env.REPO ?? path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(REPO, "package.json"));

const [mode, ...args] = process.argv.slice(2);

if (mode === "dump") {
    const [dialect, target] = args;
    const snap = dialect === "sqlite" ? dumpSqlite(target) : await dumpPg(target);
    process.stdout.write(JSON.stringify(sortDeep(snap), null, 2) + "\n");
} else if (mode === "counts") {
    const [dialect, target] = args;
    const counts = dialect === "sqlite" ? countSqlite(target) : await countPg(target);
    for (const [t, n] of Object.entries(counts).sort()) console.log(`${t}\t${n}`);
} else if (mode === "compare") {
    const [expectedPath, actualPath] = args;
    const expected = JSON.parse(fs.readFileSync(expectedPath, "utf8"));
    const actual = JSON.parse(fs.readFileSync(actualPath, "utf8"));
    const problems = compare(expected, actual);
    if (problems.length) {
        for (const p of problems) console.log(p);
        process.exit(1);
    }
    console.log("Schemas match.");
} else {
    console.error("usage: introspect.mjs dump <sqlite|pg> <target> | compare <a> <b>");
    process.exit(2);
}

function dumpSqlite(file) {
    const Database = require("better-sqlite3");
    const db = new Database(file, { readonly: true });
    const tables = db
        .prepare(
            `SELECT name FROM sqlite_master WHERE type='table'
             AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%'`
        )
        .all()
        .map((r) => r.name);

    const out = {};
    for (const t of tables) {
        const q = (s) => db.prepare(s).all();
        const columns = {};
        for (const c of q(`PRAGMA table_xinfo('${t}')`)) {
            columns[c.name] = {
                type: String(c.type).toLowerCase(),
                notNull: !!c.notnull,
                default: normDefault(c.dflt_value),
                pk: c.pk
            };
        }
        const indexes = {};
        for (const i of q(`PRAGMA index_list('${t}')`)) {
            const cols = q(`PRAGMA index_info('${i.name}')`)
                .sort((a, b) => a.seqno - b.seqno)
                .map((c) => c.name);
            // autoindex names are positional; key them by content instead
            const key = i.name.startsWith("sqlite_autoindex_")
                ? `<auto ${i.origin}>(${cols.join(",")})`
                : i.name;
            indexes[key] = { unique: !!i.unique, columns: cols, partial: !!i.partial };
        }
        const fks = q(`PRAGMA foreign_key_list('${t}')`)
            .map(
                (f) =>
                    `${f.from} -> ${f.table}(${f.to}) on update ${f.on_update} on delete ${f.on_delete}`
            )
            .sort();
        out[t] = { columns, indexes, foreignKeys: fks };
    }
    return { tables: out };
}

async function dumpPg(url) {
    const { Client } = require("pg");
    const client = new Client({ connectionString: url });
    await client.connect();
    const q = async (s) => (await client.query(s)).rows;

    const out = {};
    const cols = await q(`
        SELECT table_name, column_name, data_type, udt_name, is_nullable,
               column_default, character_maximum_length, numeric_precision
        FROM information_schema.columns
        WHERE table_schema = 'public'`);
    for (const c of cols) {
        out[c.table_name] ??= { columns: {}, constraints: {}, indexes: {} };
        out[c.table_name].columns[c.column_name] = {
            type: c.data_type === "USER-DEFINED" ? c.udt_name : c.data_type,
            maxLength: c.character_maximum_length,
            notNull: c.is_nullable === "NO",
            default: normDefault(c.column_default)
        };
    }
    const cons = await q(`
        SELECT rel.relname AS table_name, con.conname, pg_get_constraintdef(con.oid) AS def
        FROM pg_constraint con
        JOIN pg_class rel ON rel.oid = con.conrelid
        JOIN pg_namespace ns ON ns.oid = rel.relnamespace
        WHERE ns.nspname = 'public'`);
    for (const c of cons) out[c.table_name].constraints[c.conname] = c.def;

    const idx = await q(`
        SELECT tablename, indexname, indexdef FROM pg_indexes
        WHERE schemaname = 'public'`);
    for (const i of idx) out[i.tablename].indexes[i.indexname] = i.indexdef;

    const enums = {};
    for (const e of await q(`
        SELECT t.typname, e.enumlabel FROM pg_type t
        JOIN pg_enum e ON e.enumtypid = t.oid
        JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public' ORDER BY e.enumsortorder`)) {
        (enums[e.typname] ??= []).push(e.enumlabel);
    }
    await client.end();
    return { tables: out, enums };
}

function countSqlite(file) {
    const Database = require("better-sqlite3");
    const db = new Database(file, { readonly: true });
    const out = {};
    for (const { name } of db
        .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
        .all()) {
        out[name] = db.prepare(`SELECT count(*) AS n FROM "${name}"`).get().n;
    }
    return out;
}

async function countPg(url) {
    const { Client } = require("pg");
    const client = new Client({ connectionString: url });
    await client.connect();
    const out = {};
    const { rows } = await client.query(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`
    );
    for (const { tablename } of rows) {
        const r = await client.query(`SELECT count(*)::int AS n FROM "${tablename}"`);
        out[tablename] = r.rows[0].n;
    }
    await client.end();
    return out;
}

function normDefault(d) {
    if (d === null || d === undefined) return null;
    let s = String(d).trim();
    // sqlite keeps the literal text of the DEFAULT clause, which varies with
    // how it was written: `(0)` vs `0`, `'x'` vs `"x"`, `false` vs `0`
    while (s.startsWith("(") && s.endsWith(")")) s = s.slice(1, -1).trim();
    if (/^".*"$/.test(s)) s = `'${s.slice(1, -1)}'`;
    if (s.toLowerCase() === "false") s = "0";
    if (s.toLowerCase() === "true") s = "1";
    return s;
}

function sortDeep(v) {
    if (Array.isArray(v)) return v.map(sortDeep);
    if (v && typeof v === "object") {
        return Object.fromEntries(
            Object.keys(v)
                .sort()
                .map((k) => [k, sortDeep(v[k])])
        );
    }
    return v;
}

// Walk both snapshots and describe every difference in terms of
// "fresh install has X, migrated DB has Y".
function compare(expected, actual) {
    const problems = [];
    const walk = (a, b, where) => {
        const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);
        if (isObj(a) && isObj(b)) {
            for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
                const p = where ? `${where}.${k}` : k;
                if (!(k in b)) problems.push(`MISSING in migrated DB:  ${p}  = ${JSON.stringify(a[k])}`);
                else if (!(k in a)) problems.push(`EXTRA in migrated DB:    ${p}  = ${JSON.stringify(b[k])}`);
                else walk(a[k], b[k], p);
            }
        } else if (JSON.stringify(a) !== JSON.stringify(b)) {
            problems.push(
                `DIFFERENT:  ${where}\n    fresh:    ${JSON.stringify(a)}\n    migrated: ${JSON.stringify(b)}`
            );
        }
    };
    walk(expected, actual, "");
    return problems;
}
