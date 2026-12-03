#!/usr/bin/env node
// Keep messages/<locale>.json in step with messages/en-US.json and move
// strings in and out of a model for translation. See docs/translations.md.
//
//   node scripts/translations.mjs status   [--locale de-DE,fr-FR]
//   node scripts/translations.mjs sync
//   node scripts/translations.mjs extract  [--locale ...] [--chunk-size 80]
//                                          [--keys a,b] [--invalid]
//                                          [--untranslated]
//   node scripts/translations.mjs apply    [--locale ...]
//   node scripts/translations.mjs validate [--locale ...] [--strict]
//   node scripts/translations.mjs init     [--ref <git-ref>]
//
// en-US.json is the source. scripts/translations-source.json records a short
// hash of the en-US text that the current translations were made from, so a
// changed English string can be told apart from an unchanged one.
//
// sync      drops keys from every locale that en-US no longer has, drops
//           translations whose en-US text changed since they were made,
//           rewrites each locale in en-US key order and records the current
//           en-US hashes. After it, "needs translating" is simply "missing".
// extract   runs sync, then writes the missing keys of each locale to
//           .translations/<locale>/NNN.json chunks. Each chunk carries its
//           own instructions and a glossary, so any model can work from it.
//           --keys, --invalid (fails validate) and --untranslated (identical
//           to en-US) also redo existing translations.
// apply     reads .translations/<locale>/NNN.out.json files, validates every
//           string (ICU syntax, same placeholders, same tags, same select
//           options) and merges the valid ones into messages/<locale>.json.
//           Rejected strings stay missing; run extract again to retry them.
// validate  checks every locale file: no extra keys, valid ICU, placeholders
//           and tags matching en-US. --strict also fails on missing or
//           stale strings.
// init      writes translations-source.json from en-US at a git ref (default
//           the working tree), declaring the current translations up to date
//           with that version of the English text.

import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const messagesDir = path.join(root, "messages");
const sourceLocale = "en-US";
const sourcePath = path.join(messagesDir, `${sourceLocale}.json`);
const statePath = path.join(root, "scripts/translations-source.json");
const workDir = path.join(root, ".translations");

// Language names given to the model. Anything not listed falls back to
// Intl.DisplayNames ("German (Germany)").
const languageNames = {
    "zh-CN": "Simplified Chinese (Mainland China)",
    "zh-TW": "Traditional Chinese (Taiwan)",
    "pt-PT": "European Portuguese (Portugal, not Brazilian)",
    "nb-NO": "Norwegian Bokmål",
    "es-ES": "Spanish (Spain)"
};

// en-US keys whose translations are passed to the model as a glossary when
// the English term shows up in a chunk, so product nouns stay consistent.
const glossaryKeys = [
    "site",
    "sites",
    "resource",
    "resources",
    "aiUsageResourceTypePublic",
    "aiUsageResourceTypeSite",
    "client",
    "clients",
    "org",
    "orgs",
    "identityProvider",
    "domain",
    "domains",
    "target",
    "role",
    "roles",
    "user",
    "users",
    "clientSettingsExitNode",
    "settings",
    "blueprints",
    "apiKeys",
    "accessToken",
    "rules",
    "billing",
    "license",
    "healthCheck",
    "proxy",
    "authentication",
    "subnet",
    "alias"
];

// Product and protocol names that must never be translated.
const keepAsIs = [
    "Pangolin",
    "Newt",
    "Olm",
    "Gerbil",
    "Badger",
    "Traefik",
    "WireGuard",
    "Fossorial",
    "Docker",
    "Kubernetes",
    "OIDC",
    "SAML",
    "SSO",
    "SSH",
    "RDP",
    "VNC",
    "HTTP",
    "HTTPS",
    "TCP",
    "UDP",
    "DNS",
    "TLS",
    "API",
    "CIDR"
];

// ---------------------------------------------------------------- helpers

function parseArgs(argv) {
    const [command, ...rest] = argv;
    const opts = {};
    for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (!a.startsWith("--")) fail(`Unexpected argument: ${a}`);
        const name = a.slice(2);
        const next = rest[i + 1];
        if (next === undefined || next.startsWith("--")) opts[name] = true;
        else {
            opts[name] = next;
            i++;
        }
    }
    return { command, opts };
}

function fail(msg) {
    console.error(msg);
    process.exit(1);
}

const list = (v) =>
    typeof v === "string"
        ? v
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
        : [];

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJson(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 4) + "\n");
}

// Flat Map of "a.b.c" -> string, in file order.
function flatten(obj, prefix = "", out = new Map()) {
    for (const [k, v] of Object.entries(obj)) {
        if (v && typeof v === "object") flatten(v, `${prefix}${k}.`, out);
        else out.set(`${prefix}${k}`, v);
    }
    return out;
}

// Rebuild a nested object shaped and ordered like `shape` (en-US), taking
// values from the flat map. Keys missing from the map are left out.
function unflattenLike(shape, flat, prefix = "") {
    const out = {};
    for (const [k, v] of Object.entries(shape)) {
        const key = `${prefix}${k}`;
        if (v && typeof v === "object") {
            const child = unflattenLike(v, flat, `${key}.`);
            if (Object.keys(child).length) out[k] = child;
        } else if (flat.has(key)) out[k] = flat.get(key);
    }
    return out;
}

const hash = (text) =>
    crypto.createHash("sha256").update(text).digest("hex").slice(0, 10);

function allLocales() {
    return fs
        .readdirSync(messagesDir)
        .filter((f) => f.endsWith(".json") && f !== `${sourceLocale}.json`)
        .map((f) => f.slice(0, -5))
        .sort();
}

function selectedLocales(opts) {
    const all = allLocales();
    const wanted = list(opts.locale);
    for (const l of wanted)
        if (!all.includes(l)) fail(`No messages/${l}.json (have ${all})`);
    return wanted.length ? wanted : all;
}

function languageName(locale) {
    if (languageNames[locale]) return languageNames[locale];
    try {
        return new Intl.DisplayNames(["en"], { type: "language" }).of(locale);
    } catch {
        return locale;
    }
}

function loadSource() {
    const tree = readJson(sourcePath);
    return { tree, flat: flatten(tree) };
}

function loadState() {
    if (!fs.existsSync(statePath))
        fail(
            "scripts/translations-source.json is missing. Run `node scripts/translations.mjs init` once."
        );
    return readJson(statePath);
}

function loadLocale(locale) {
    return flatten(readJson(path.join(messagesDir, `${locale}.json`)));
}

function writeLocale(locale, sourceTree, flat) {
    writeJson(
        path.join(messagesDir, `${locale}.json`),
        unflattenLike(sourceTree, flat)
    );
}

// ------------------------------------------------------------ ICU checking

let icuParse;
async function loadParser() {
    try {
        icuParse = (await import("@formatjs/icu-messageformat-parser")).parse;
    } catch {
        fail(
            "Can't load @formatjs/icu-messageformat-parser (a dependency of next-intl). Run `npm ci` first."
        );
    }
}

// Shape of an ICU message: argument name -> kind, tag names, select options.
// Plural branches are not compared because languages use different plural
// categories (one/few/many/other); only `other` is required.
function shape(message) {
    const ast = icuParse(message);
    const args = new Map();
    const tags = new Set();
    const selects = new Map();
    const problems = [];
    const kinds = ["", "arg", "number", "date", "time", "select", "plural"];
    const walk = (els) => {
        for (const el of els) {
            if (el.type >= 1 && el.type <= 6) {
                const kind = kinds[el.type];
                const prev = args.get(el.value);
                if (prev && prev !== kind && prev !== "arg" && kind !== "arg")
                    problems.push(`{${el.value}} used as ${prev} and ${kind}`);
                if (!prev || prev === "arg") args.set(el.value, kind);
            }
            if (el.type === 5) {
                selects.set(el.value, Object.keys(el.options).sort().join("|"));
            }
            if (el.type === 6 && !("other" in el.options))
                problems.push(`plural {${el.value}} has no "other" branch`);
            if (el.type === 5 || el.type === 6)
                for (const o of Object.values(el.options)) walk(o.value);
            if (el.type === 8) {
                tags.add(el.value);
                walk(el.children);
            }
        }
    };
    walk(ast);
    return { args, tags, selects, problems };
}

// Returns a list of problems with `translation` as a translation of `source`.
function checkString(source, translation) {
    if (typeof translation !== "string") return ["not a string"];
    if (!translation.trim()) return ["empty"];
    let s, t;
    try {
        s = shape(source);
    } catch {
        return []; // source itself isn't valid ICU; nothing to compare against
    }
    try {
        t = shape(translation);
    } catch (e) {
        return [`invalid ICU syntax (${e.message})`];
    }
    const problems = [...t.problems];
    const fmt = (m) => [...m.keys()].map((k) => `{${k}}`).join(" ") || "none";
    for (const [name, kind] of s.args) {
        if (!t.args.has(name)) problems.push(`missing {${name}}`);
        else if (t.args.get(name) !== kind && kind !== "arg")
            problems.push(`{${name}} should be ${kind}`);
    }
    for (const name of t.args.keys())
        if (!s.args.has(name))
            problems.push(`unknown {${name}} (source has ${fmt(s.args)})`);
    for (const tag of s.tags)
        if (!t.tags.has(tag)) problems.push(`missing <${tag}>`);
    for (const tag of t.tags)
        if (!s.tags.has(tag)) problems.push(`unknown <${tag}>`);
    for (const [name, opts] of s.selects)
        if (t.selects.has(name) && t.selects.get(name) !== opts)
            problems.push(`select {${name}} options must stay ${opts}`);
    return problems;
}

// ---------------------------------------------------------------- commands

// What sync would do, without writing anything.
function plan(source, state, locales) {
    const changed = new Set(
        [...source.flat]
            .filter(([k, v]) => k in state && state[k] !== hash(v))
            .map(([k]) => k)
    );
    const perLocale = locales.map((locale) => {
        const flat = loadLocale(locale);
        const extra = [...flat.keys()].filter((k) => !source.flat.has(k));
        const stale = [...flat.keys()].filter((k) => changed.has(k));
        const missing = [...source.flat.keys()].filter(
            (k) => !flat.has(k) || changed.has(k)
        );
        const untranslated = [...flat].filter(
            ([k, v]) =>
                source.flat.get(k) === v &&
                !changed.has(k) &&
                /\p{L}{2}/u.test(v)
        ).length;
        return { locale, flat, extra, stale, missing, untranslated };
    });
    return { changed, perLocale };
}

function cmdStatus(opts) {
    const source = loadSource();
    const state = loadState();
    const { changed, perLocale } = plan(source, state, selectedLocales(opts));
    const unrecorded = [...source.flat.keys()].filter((k) => !(k in state));
    console.log(
        `en-US: ${source.flat.size} keys, ${changed.size} changed since last sync, ${unrecorded.length} not yet recorded\n`
    );
    const rows = [
        ["locale", "to translate", "stale", "extra", "same as en-US"],
        ...perLocale.map((p) => [
            p.locale,
            p.missing.length,
            p.stale.length,
            p.extra.length,
            p.untranslated
        ])
    ];
    const widths = rows[0].map((_, i) =>
        Math.max(...rows.map((r) => String(r[i]).length))
    );
    for (const r of rows)
        console.log(r.map((c, i) => String(c).padEnd(widths[i])).join("  "));
    console.log(
        "\n'to translate' includes stale strings. 'same as en-US' is informational:" +
            "\nsome are left over from Crowdin's untranslated fallback (see extract --untranslated)."
    );
}

function cmdSync({ quiet = false } = {}) {
    const source = loadSource();
    const state = loadState();
    const { perLocale } = plan(source, state, allLocales());
    for (const p of perLocale) {
        for (const k of [...p.extra, ...p.stale]) p.flat.delete(k);
        writeLocale(p.locale, source.tree, p.flat);
        if (!quiet || p.extra.length || p.stale.length)
            console.log(
                `${p.locale}: removed ${p.extra.length} extra, ${p.stale.length} stale; ${p.missing.length} to translate`
            );
    }
    const next = {};
    for (const [k, v] of source.flat) next[k] = hash(v);
    writeJson(statePath, next);
}

async function cmdExtract(opts) {
    if (opts.invalid) await loadParser();
    cmdSync({ quiet: true });
    const source = loadSource();
    const locales = selectedLocales(opts);
    const forced = list(opts.keys);
    for (const k of forced)
        if (!source.flat.has(k)) fail(`--keys: ${k} is not in en-US.json`);
    const maxKeys = Number(opts["chunk-size"] ?? 80);
    const maxChars = Number(opts["chunk-chars"] ?? 6000);

    const files = [];
    for (const locale of locales) {
        const dir = path.join(workDir, locale);
        fs.rmSync(dir, { recursive: true, force: true });
        const flat = loadLocale(locale);
        const current = new Map();
        const todo = [];
        for (const [k, en] of source.flat) {
            const have = flat.get(k);
            const retranslate =
                forced.includes(k) ||
                (opts.untranslated && have === en && /\p{L}{2}/u.test(en)) ||
                (opts.invalid &&
                    have !== undefined &&
                    checkString(en, have).length > 0);
            if (have === undefined) todo.push(k);
            else if (retranslate) {
                todo.push(k);
                current.set(k, have);
            }
        }
        if (!todo.length) continue;

        const glossary = Object.fromEntries(
            glossaryKeys
                .filter((k) => source.flat.has(k) && flat.has(k))
                .map((k) => [source.flat.get(k), flat.get(k)])
        );

        let chunks = [[]];
        let chars = 0;
        for (const k of todo) {
            const len = source.flat.get(k).length;
            let last = chunks[chunks.length - 1];
            if (
                last.length &&
                (last.length >= maxKeys || chars + len > maxChars)
            ) {
                chunks.push((last = []));
                chars = 0;
            }
            last.push(k);
            chars += len;
        }

        chunks.forEach((keys, i) => {
            const name = String(i + 1).padStart(3, "0");
            const file = path.join(dir, `${name}.json`);
            const out = path.relative(root, path.join(dir, `${name}.out.json`));
            const text = keys.map((k) => source.flat.get(k)).join("\n");
            const usedGlossary = Object.fromEntries(
                Object.entries(glossary).filter(([en]) =>
                    new RegExp(`\\b${en.replace(/\W/g, "\\$&")}\\b`, "i").test(
                        text
                    )
                )
            );
            const chunk = {
                locale,
                language: languageName(locale),
                output: out,
                instructions: instructions(locale, out),
                keepAsIs,
                glossary: usedGlossary,
                strings: Object.fromEntries(
                    keys.map((k) => [k, source.flat.get(k)])
                )
            };
            const cur = keys.filter((k) => current.has(k));
            if (cur.length)
                chunk.currentTranslations = Object.fromEntries(
                    cur.map((k) => [k, current.get(k)])
                );
            writeJson(file, chunk);
            files.push({ file: path.relative(root, file), n: keys.length });
        });
    }

    if (!files.length) {
        console.log("Nothing to translate.");
        return;
    }
    const total = files.reduce((a, f) => a + f.n, 0);
    console.log(`Wrote ${files.length} chunks, ${total} strings:`);
    for (const f of files) console.log(`  ${f.file}  (${f.n})`);
}

function instructions(locale, out) {
    return [
        `Translate every value in "strings" from English into ${languageName(locale)} for the Pangolin dashboard (a self-hosted reverse proxy, VPN and zero-trust access product).`,
        `Write the result to ${out} as one flat JSON object with exactly the same keys as "strings" and the translations as values. No other keys, no comments, no wrapping object.`,
        `Keys are camelCase identifiers; read them as hints about where the text appears (buttons, titles, descriptions, toasts, errors).`,
        `Messages are ICU MessageFormat. Copy every {placeholder} and every <tag>...</tag> unchanged; translate only the text around and inside them. Keep argument names, plural/select keywords and select option names exactly as in English. In plural branches use the plural categories your language needs (one, few, many, other); "#" stands for the number and "other" is required.`,
        `An apostrophe directly before { or } starts an ICU quoted literal and hides the placeholder. Use a typographic apostrophe (’) or a doubled one ('') there.`,
        `Keep the names in "keepAsIs" unchanged. Use the terms in "glossary" for those English words so the UI stays consistent.`,
        `Match the register and tone of the existing messages/${locale}.json (formal or informal address, punctuation, capitalisation style). Keep the length close to the English for button and column labels.`,
        `If "currentTranslations" is present, it holds the existing translation of a string that is being redone: improve on it rather than copying it, unless it is already right.`,
        `Keep Markdown, backticks, URLs, code, CLI flags, file paths and units as they are.`
    ];
}

async function cmdApply(opts) {
    await loadParser();
    const source = loadSource();
    let applied = 0;
    let rejected = 0;
    for (const locale of selectedLocales(opts)) {
        const dir = path.join(workDir, locale);
        if (!fs.existsSync(dir)) continue;
        const outs = fs
            .readdirSync(dir)
            .filter((f) => f.endsWith(".out.json"))
            .sort();
        if (!outs.length) continue;
        const flat = loadLocale(locale);
        let n = 0;
        for (const outName of outs) {
            const chunkFile = path.join(dir, outName.replace(".out", ""));
            const rel = path.relative(root, path.join(dir, outName));
            if (!fs.existsSync(chunkFile)) {
                console.log(`${rel}: no matching chunk file, skipped`);
                continue;
            }
            const chunk = readJson(chunkFile);
            let out;
            try {
                out = readJson(path.join(dir, outName));
            } catch (e) {
                console.log(`${rel}: not valid JSON (${e.message})`);
                rejected += Object.keys(chunk.strings).length;
                continue;
            }
            if (out.strings && typeof out.strings === "object")
                out = out.strings;
            for (const [key, value] of Object.entries(out)) {
                const reject = (why) => {
                    console.log(`${rel}: ${key}: ${why}`);
                    rejected++;
                };
                if (!(key in chunk.strings)) {
                    reject("not in this chunk");
                    continue;
                }
                const en = source.flat.get(key);
                if (en === undefined) {
                    reject("no longer in en-US.json");
                    continue;
                }
                if (en !== chunk.strings[key]) {
                    reject("en-US text changed since extract");
                    continue;
                }
                const problems = checkString(en, value);
                if (problems.length) {
                    reject(problems.join("; "));
                    continue;
                }
                flat.set(key, value);
                n++;
            }
            const missed = Object.keys(chunk.strings).filter(
                (k) => !(k in out)
            );
            if (missed.length) {
                console.log(
                    `${rel}: ${missed.length} keys not translated: ${missed.join(", ")}`
                );
                rejected += missed.length;
            }
        }
        writeLocale(locale, source.tree, flat);
        console.log(`${locale}: applied ${n}`);
        applied += n;
    }
    console.log(
        `\nApplied ${applied}, rejected ${rejected}.` +
            (rejected
                ? " Run extract again to retry the rejected strings."
                : "")
    );
    process.exitCode = rejected ? 1 : 0;
}

async function cmdValidate(opts) {
    await loadParser();
    const source = loadSource();
    const state = loadState();
    const { perLocale } = plan(source, state, selectedLocales(opts));
    let errors = 0;
    let pending = 0;
    for (const [k, v] of source.flat) {
        try {
            shape(v);
        } catch (e) {
            console.log(`en-US: ${k}: invalid ICU syntax (${e.message})`);
            errors++;
        }
    }
    for (const p of perLocale) {
        const bad = [];
        for (const [k, v] of p.flat) {
            if (!source.flat.has(k)) continue;
            const problems = checkString(source.flat.get(k), v);
            if (problems.length) bad.push(`  ${k}: ${problems.join("; ")}`);
        }
        errors += bad.length + p.extra.length;
        pending += p.missing.length;
        const parts = [];
        if (p.extra.length) parts.push(`${p.extra.length} extra`);
        if (bad.length) parts.push(`${bad.length} invalid`);
        if (p.missing.length) parts.push(`${p.missing.length} to translate`);
        console.log(`${p.locale}: ${parts.join(", ") || "ok"}`);
        for (const line of bad) console.log(line);
    }
    if (errors)
        console.log(
            "\nRedo invalid translations with `extract --invalid`. Problems in en-US itself must be fixed by hand."
        );
    if (errors || (opts.strict && pending)) process.exitCode = 1;
}

function cmdInit(opts) {
    if (fs.existsSync(statePath) && !opts.force)
        fail(
            "scripts/translations-source.json already exists. Pass --force to overwrite it."
        );
    let tree;
    if (typeof opts.ref === "string") {
        tree = JSON.parse(
            execFileSync(
                "git",
                ["show", `${opts.ref}:messages/${sourceLocale}.json`],
                { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 }
            )
        );
    } else tree = readJson(sourcePath);
    const out = {};
    for (const [k, v] of flatten(tree)) out[k] = hash(v);
    writeJson(statePath, out);
    console.log(
        `Recorded ${Object.keys(out).length} en-US hashes from ${opts.ref ?? "the working tree"}.`
    );
}

// ------------------------------------------------------------------- main

const { command, opts } = parseArgs(process.argv.slice(2));
const commands = {
    status: cmdStatus,
    sync: () => cmdSync(),
    extract: cmdExtract,
    apply: cmdApply,
    validate: cmdValidate,
    init: cmdInit
};
if (!commands[command])
    fail(
        `Usage: node scripts/translations.mjs <${Object.keys(commands).join("|")}> [options]\nSee docs/translations.md.`
    );
await commands[command](opts);
