# Translations

`messages/en-US.json` is the source of truth. Developers add and edit keys
there only. Every other `messages/<locale>.json` is produced by a periodic
translation run done with a coding model (Claude Code, Codex, or anything else
that can read and write files), driven by `scripts/translations.mjs`. Crowdin
is no longer used.

If a locale file is missing a key, the dashboard shows the English string
(`src/i18n/request.ts` merges en-US underneath every locale), so a locale
being behind is never visible as a raw key.

## Files

| Path | What it is |
| --- | --- |
| `messages/en-US.json` | Source strings. Edited by hand. |
| `messages/<locale>.json` | Translations. Written only by `scripts/translations.mjs`. Same key order and nesting as en-US. |
| `scripts/translations-source.json` | Short hash of the en-US text each key was last translated from. Lets `sync` tell a changed English string from an unchanged one. Commit it together with the locale files. |
| `.translations/<locale>/NNN.json` | Work chunks written by `extract`. Gitignored. |
| `.translations/<locale>/NNN.out.json` | The model's translation of a chunk. Read by `apply`. Gitignored. |

The locales are the files in `messages/`. To add a language, create
`messages/<locale>.json` containing `{}`, add the locale to
`src/i18n/config.ts`, and do a run. To drop one, delete the file and the entry.

## Commands

All of them take `--locale de-DE,fr-FR` to limit the locales (except `sync`
and `init`, which always cover every locale).

| npm script | Does |
| --- | --- |
| `translations:status` | Per locale: strings to translate, stale strings, extra keys, strings identical to English. Read-only. |
| `translations:sync` | Removes keys en-US no longer has, removes translations whose English text changed, rewrites each file in en-US order, records the current en-US hashes. |
| `translations:extract` | Runs `sync`, then writes the missing strings of each locale into chunks of up to 80 strings / 6000 characters (`--chunk-size`, `--chunk-chars`). Wipes that locale's old chunks first. |
| `translations:apply` | Validates each `NNN.out.json` and merges the valid strings. Prints every rejected string with the reason and exits 1 if any were rejected. |
| `translations:validate` | Checks every locale file against en-US: extra keys, ICU syntax, placeholders, tags, select options. `--strict` also fails on untranslated strings. |

Options of `extract` that redo strings that already have a translation:

- `--keys a,b.c` redoes those keys (dotted path for nested keys).
- `--invalid` redoes every translation that fails `validate`.
- `--untranslated` redoes strings identical to English. Crowdin filled
  untranslated strings with the English text, so there are 60-170 of these per
  locale. Some are correct as English ("Proxy", "OIDC"); the model will keep
  those, so they show up again on the next `--untranslated` run. Use this
  option occasionally, not on every run.

`node scripts/translations.mjs init [--ref <git-ref>] [--force]` rebuilds
`translations-source.json` from en-US at a git ref, declaring the current
translations to be up to date with that English text. Only needed if the file
is lost or corrupted.

## What `apply` checks

Each translated string is parsed with the same ICU parser next-intl uses and
compared with the English string:

- it parses (an apostrophe before `{` hides a placeholder in ICU, a common
  breakage in French and Italian);
- it has the same `{arguments}` with the same kinds (plain, plural, select,
  number, date);
- it has the same `<tags>`;
- each `select` has the same options, and each `plural` has an `other` branch
  (plural categories may differ by language);
- the English text didn't change between `extract` and `apply`.

It can't catch a wrong or awkward translation, translated code in examples
(`contains(groups, 'admin')`), or inconsistent terms. Those need the review
step below.

## Runbook

Run this before each release, or weekly. A typical run after a release cycle
is a few dozen new strings per locale and takes one chunk per locale.

1. Start from an up-to-date `dev` and create a branch, e.g.
   `translations/2026-12-03`.
2. `npm run translations:status` to see the size of the run.
3. `npm run translations:extract`. It prints the chunk files.
4. Translate every chunk: read `.translations/<locale>/NNN.json` and write the
   file named in its `output` field. The chunk holds its own instructions,
   glossary and list of names to keep, so the model needs nothing else. With
   Claude Code, the `translations` skill does steps 3-7. With more than a
   handful of chunks, give each locale to its own agent so they run in
   parallel.
5. `npm run translations:apply`. If it rejected anything, run `extract` again
   (it now contains only the rejected strings), translate, `apply`. Repeat
   until `status` shows 0 to translate.
6. `npm run translations:validate` must pass.
7. Review. `git diff --stat messages/` should show changes only where you
   expect them. Spot-check a few strings per locale with `git diff`,
   especially long descriptions, plurals and anything with tags. If you read a
   language, check it; otherwise ask the model for a back-translation of a
   sample.
8. Commit `messages/*.json` and `scripts/translations-source.json` together
   and open a PR.

To fix a bad translation reported by a user: `npm run translations:extract --
--locale <locale> --keys <key>`, translate, `apply`. Never edit a locale file
by hand for anything bigger than a single string, and if you do, run
`translations:validate` afterwards.

## Known issues to clear on the first run

As of December 2026 (state left by Crowdin):

- Every locale has 23 keys en-US dropped; `sync` removes them.
- `zh-TW` is far behind: about 1450 strings to translate and 860 obsolete
  keys.
- `validate` reports about 35 broken translations, including fr-FR strings
  shifted onto the wrong keys and tr-TR placeholders translated into Turkish.
  Run `extract --invalid` to redo them.
- `containerLabelEmpty` in en-US is `"<empty>"`, which ICU reads as an
  unclosed tag. Fix it in en-US.
- `da-DK.json` exists but `da-DK` isn't in `src/i18n/config.ts`, so it can't
  be selected.
- Terms aren't always consistent (de-DE translates "Sites" as both
  "Standorte" and "Seiten"). The chunk glossary takes terms from each
  locale's translation of a few keys (`glossaryKeys` in the script), so fix
  those keys first with `--keys` and later runs will follow them.
