// The routers must take logActionAudit from #dynamic/middlewares, which
// resolves to the real audit middleware in enterprise/saas builds.
// @server/middlewares only exports the OSS placeholder that calls next()
// and writes nothing, so importing it from there silently disables action
// audit logging for every route in that router.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const routers = ["server/routers/external.ts", "server/routers/integration.ts"];

function importSourcesOf(file: string, name: string): string[] {
    const source = fs.readFileSync(path.resolve(file), "utf8");
    const sources: string[] = [];
    const importRe = /import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
    for (const match of source.matchAll(importRe)) {
        const names = match[1].split(",").map((n) => n.trim());
        if (names.includes(name)) {
            sources.push(match[2]);
        }
    }
    return sources;
}

for (const file of routers) {
    test(`${file} imports logActionAudit from #dynamic/middlewares`, () => {
        assert.deepEqual(importSourcesOf(file, "logActionAudit"), [
            "#dynamic/middlewares"
        ]);
    });
}
