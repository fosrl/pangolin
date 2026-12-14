---
name: translations
description: Use whenever asked to translate the dashboard, update or sync translations, run a translation pass, fix a bad translation, add a language, or change any messages/*.json file other than en-US.json. Drives scripts/translations.mjs (status, sync, extract, apply, validate) and translates the extracted chunks.
---

Read `docs/translations.md` first. The rules:

- Locale files (`messages/<locale>.json`, everything but en-US) are written
  only through `scripts/translations.mjs`. Don't edit them by hand and don't
  add keys to them; add new keys to `messages/en-US.json` only.
- Work on a branch. Commit `messages/*.json` and
  `scripts/translations-source.json` together.

## A translation run

1. `npm run translations:status`, then `npm run translations:extract` (add
   `-- --locale x,y` to limit, `--invalid` to also redo broken translations,
   `--keys a,b` to redo specific keys).
2. Translate each chunk it lists. Read `.translations/<locale>/NNN.json`,
   follow its `instructions`, and write the flat JSON object to the path in
   its `output` field. Before the first chunk of a locale, read ~40 lines of
   the existing `messages/<locale>.json` to pick up its register (formal or
   informal "you") and style.
   - Translate the strings yourself. Don't write a script that calls an API
     or uses a dictionary.
   - Keep `{args}`, `<tags>`, plural/select syntax, code, URLs and the
     `keepAsIs` names exactly as in English.
   - Use the `glossary` terms.
   - Every key in `strings` must be in the output, and nothing else.
3. If there are more than 4 chunks, spawn one subagent per locale (run them
   in parallel). Tell each one: the locale, the chunk paths, to read
   `.claude/skills/translations/SKILL.md` step 2, and to only write
   `.out.json` files (no other files, no git, no `apply`). Then run `apply`
   yourself once they finish.
4. `npm run translations:apply`. For every rejected string, run `extract`
   again (it now contains only what is still missing), translate, and
   `apply`. Stop when `npm run translations:status` shows 0 to translate.
5. `npm run translations:validate` must pass. A problem reported for
   `en-US` itself needs a fix in en-US.json; tell the user rather than
   changing English copy on your own.
6. Review `git diff --stat messages/` and read a sample of the diff per
   locale. Report to the user: strings translated per locale, anything you
   rejected or were unsure about, and validate output.
