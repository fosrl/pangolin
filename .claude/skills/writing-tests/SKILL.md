---
name: writing-tests
description: Use whenever adding, changing, fixing or running tests (`*.test.ts`), adding a regression test for a bug fix, testing code that reads or writes the database, or when `npm test` fails. Covers node:test usage, testing against the existing dev database without creating one, and working around import cycles.
---

Read `docs/testing.md` before writing a test. Key rules:

- `node:test` + `node:assert/strict`, in `<name>.test.ts` next to the code.
  `npm test` finds every `*.test.ts` under `server/` and `src/`. Run one file
  with `npm run test:file -- path/to/file.test.ts`. Don't add a test
  framework, an assert helper, `console.log` progress lines or `process.exit`.
- Import and test the real function. Never copy its body into the test, and
  don't assert against hard-coded arrays that restate the code. If importing
  it fails with `reading 'getRawConfig'` or `before initialization`, that's
  an import cycle: move the pure logic into a small module the original
  imports (see `server/lib/traefik/wildcardCoverage.ts`), don't reorder imports
  in the test.
- DB tests use the dev database `config/config.yml` points at. Never create,
  migrate, copy or delete a database: no `mkdtemp` + `config/` + symlinks, no
  child process running `server/db/migrate.ts`, no separate "child test"
  scripts. Call the code in-process.
- In DB tests, create rows with `testId()` / `createTestOrg()` from `@test/db`,
  scope every query and assertion to your own ids (never whole-table counts),
  and delete what you made in `after()`. Rows outside the org (exit nodes,
  domains, newts, `logsDb` rows) need their own cleanup.
- Don't run code that rewrites rows across the whole database in a way that
  depends on test-only config. Test the decision as a pure function instead
  (`server/setup/copyInConfig.test.ts`).
- No skipped tests. A test that needs Redis or Docker is an integration test:
  name it `<name>.itest.ts` (run by `npm run test:integration`, not
  `npm test`), throw at the top if its env vars are missing, and add the
  service to CI. See `server/private/wsGateway/gateway.itest.ts`.
- After touching `#dynamic` imports or moving code, run `npm test` under both
  `npm run set:oss` and `npm run set:enterprise`, then switch back to the
  build you started on.
