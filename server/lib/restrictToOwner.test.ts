import { restrictToOwner } from "./restrictToOwner";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "restrict-to-owner-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

function create(name: string, mode: number) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, "secret");
    fs.chmodSync(file, mode);
    return file;
}

const modeOf = (file: string) => fs.statSync(file).mode & 0o777;

test("restricts only the files that grant group or other access", () => {
    const worldReadable = create("config.yml", 0o644);
    const groupReadable = create("db.sqlite", 0o640);
    const ownerOnly = create("privateConfig.yml", 0o600);
    const missing = path.join(dir, "config.yaml");
    // The migration backups directory must stay traversable.
    const backups = path.join(dir, "backups");
    fs.mkdirSync(backups);
    fs.chmodSync(backups, 0o755);

    const result = restrictToOwner([
        worldReadable,
        groupReadable,
        ownerOnly,
        missing,
        backups
    ]);

    // Already-private files are not reported, so a restart logs nothing.
    assert.deepEqual(result, {
        restricted: [worldReadable, groupReadable],
        failed: []
    });
    assert.equal(modeOf(worldReadable), 0o600);
    assert.equal(modeOf(groupReadable), 0o600);
    assert.equal(modeOf(ownerOnly), 0o600);
    assert.equal(modeOf(backups), 0o755);
    assert.equal(fs.existsSync(missing), false);
});
