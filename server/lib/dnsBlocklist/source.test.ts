import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { FileBlocklistSource } from "./fileSource";
import { ApiBlocklistSource } from "./apiSource";

describe("FileBlocklistSource", () => {
    let dir: string;
    const base = "0.0.0.0 ads.example.com\n0.0.0.0 tracker.example.net\n";

    before(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "blocklists-"));
        fs.mkdirSync(path.join(dir, "alternates", "social"), {
            recursive: true
        });
        fs.mkdirSync(path.join(dir, "alternates", "porn"), {
            recursive: true
        });
        fs.writeFileSync(path.join(dir, "hosts"), base);
        // alternates contain the base list plus their own category
        fs.writeFileSync(
            path.join(dir, "alternates", "social", "hosts"),
            base + "0.0.0.0 social.example.org\n"
        );
    });

    after(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    test("ads is the base list", async () => {
        const source = new FileBlocklistSource(dir);
        assert.deepEqual([...(await source.getCategoryDomains("ads"))].sort(), [
            "ads.example.com",
            "tracker.example.net"
        ]);
    });

    test("a category is its alternates file minus the base list", async () => {
        const source = new FileBlocklistSource(dir);
        assert.deepEqual(
            [...(await source.getCategoryDomains("social"))],
            ["social.example.org"]
        );
        assert.equal(await source.getCategoryCount("social"), 1);
    });

    test("a missing file is an empty category", async () => {
        const source = new FileBlocklistSource(dir);
        assert.equal((await source.getCategoryDomains("adult")).size, 0);
        assert.equal((await source.getCategoryDomains("gambling")).size, 0);
    });

    test("a changed file is reloaded and changes the version", async () => {
        const source = new FileBlocklistSource(dir);
        await source.getCategoryDomains("social");
        const versionBefore = await source.getVersion();
        await new Promise((r) => setTimeout(r, 20));
        fs.writeFileSync(
            path.join(dir, "alternates", "social", "hosts"),
            base + "0.0.0.0 social.example.org\n0.0.0.0 more.example.org\n"
        );
        assert.notEqual(await source.getVersion(), versionBefore);
        assert.deepEqual(
            [...(await source.getCategoryDomains("social"))].sort(),
            ["more.example.org", "social.example.org"]
        );
    });
});

describe("ApiBlocklistSource", () => {
    // What the fake API serves, by category: the list body and its version.
    const lists = new Map<string, { version: string; body: string }>();
    const requests: { url: string; ifNoneMatch?: string }[] = [];
    let failing = false;
    // Answer list requests with 429 and this Retry-After, in seconds.
    let rateLimitedFor: number | null = null;
    let server: http.Server;
    let url: string;

    before(async () => {
        server = http.createServer((req, res) => {
            requests.push({
                url: req.url ?? "",
                ifNoneMatch: req.headers["if-none-match"]
            });
            if (failing) {
                res.writeHead(503).end();
                return;
            }
            if (rateLimitedFor !== null) {
                res.writeHead(429, {
                    "Retry-After": String(rateLimitedFor)
                }).end();
                return;
            }
            if (req.url === "/dns-blocklists") {
                const categories: Record<string, object> = {};
                for (const [id, l] of lists) {
                    categories[id] = {
                        version: l.version,
                        count: l.body.split("\n").length
                    };
                }
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ data: { categories } }));
                return;
            }
            const category = req.url?.replace("/dns-blocklists/", "") ?? "";
            const list = lists.get(category);
            if (!list) {
                res.writeHead(404).end();
                return;
            }
            const etag = `"${list.version}"`;
            if (req.headers["if-none-match"] === etag) {
                res.writeHead(304, { ETag: etag }).end();
                return;
            }
            res.writeHead(200, { "Content-Type": "text/plain", ETag: etag });
            res.end(list.body);
        });
        await new Promise<void>((resolve) => server.listen(0, resolve));
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/dns-blocklists/`;
    });

    after(() => {
        server.close();
    });

    function reset() {
        lists.clear();
        requests.length = 0;
        failing = false;
        rateLimitedFor = null;
    }

    test("downloads a list the first time it is asked for", async () => {
        reset();
        lists.set("ads", {
            version: "v1",
            body: "a.example.com\nb.example.com"
        });
        lists.set("social", { version: "s1", body: "s.example.com" });
        const source = new ApiBlocklistSource(url);

        assert.deepEqual([...(await source.getCategoryDomains("ads"))].sort(), [
            "a.example.com",
            "b.example.com"
        ]);
        // the second call is served from memory
        await source.getCategoryDomains("ads");
        assert.deepEqual(
            requests.map((r) => r.url),
            ["/dns-blocklists/ads"],
            "only the asked-for category is downloaded, once"
        );
        assert.match(await source.getVersion(), /ads=v1,/);
    });

    test("concurrent first requests share one download", async () => {
        reset();
        lists.set("ads", { version: "v1", body: "a.example.com" });
        const source = new ApiBlocklistSource(url);

        await Promise.all([
            source.getCategoryDomains("ads"),
            source.getCategoryDomains("ads"),
            source.getCategoryDomains("ads")
        ]);
        assert.equal(requests.length, 1);
    });

    test("counts come from the index without downloading the list", async () => {
        reset();
        lists.set("adult", {
            version: "x1",
            body: "x.example.com\ny.example.com"
        });
        const source = new ApiBlocklistSource(url);

        assert.equal(await source.getCategoryCount("adult"), 2);
        assert.equal(await source.getCategoryCount("gambling"), 0);
        assert.deepEqual(
            requests.map((r) => r.url),
            ["/dns-blocklists"]
        );
    });

    test("an update check picks up a new version and keeps unchanged lists", async () => {
        reset();
        lists.set("ads", { version: "v1", body: "a.example.com" });
        lists.set("social", { version: "s1", body: "s.example.com" });
        const source = new ApiBlocklistSource(url);
        await source.getCategoryDomains("ads");
        await source.getCategoryDomains("social");
        const versionBefore = await source.getVersion();

        lists.set("ads", {
            version: "v2",
            body: "a.example.com\nnew.example.com"
        });
        requests.length = 0;
        await source.tick(true);

        assert.notEqual(await source.getVersion(), versionBefore);
        assert.deepEqual([...(await source.getCategoryDomains("ads"))].sort(), [
            "a.example.com",
            "new.example.com"
        ]);
        const socialCheck = requests.find(
            (r) => r.url === "/dns-blocklists/social"
        );
        assert.equal(
            socialCheck?.ifNoneMatch,
            '"s1"',
            "lists already held are asked for conditionally"
        );
    });

    test("a failed download keeps the last good list", async () => {
        reset();
        lists.set("ads", { version: "v1", body: "a.example.com" });
        const source = new ApiBlocklistSource(url);
        await source.getCategoryDomains("ads");

        failing = true;
        await source.tick(true);
        assert.deepEqual(
            [...(await source.getCategoryDomains("ads"))],
            ["a.example.com"]
        );
    });

    test("an unreachable API gives an empty list and is not retried right away", async () => {
        reset();
        failing = true;
        const source = new ApiBlocklistSource(url);

        assert.equal((await source.getCategoryDomains("ads")).size, 0);
        assert.equal((await source.getCategoryDomains("ads")).size, 0);
        assert.equal(requests.length, 1, "the second call is backed off");

        // the background retry ignores the backoff once the API is back
        failing = false;
        lists.set("ads", { version: "v1", body: "a.example.com" });
        await source.tick(true);
        assert.equal((await source.getCategoryDomains("ads")).size, 1);
    });

    test("start downloads the ads list without being asked", async () => {
        reset();
        lists.set("ads", { version: "v1", body: "a.example.com" });
        lists.set("social", { version: "s1", body: "s.example.com" });
        const source = new ApiBlocklistSource(url);
        source.start();
        try {
            // joins the download start() began rather than starting another
            assert.equal((await source.getCategoryDomains("ads")).size, 1);
            assert.deepEqual(
                requests.map((r) => r.url),
                ["/dns-blocklists/ads"]
            );
        } finally {
            source.stop();
        }
    });

    test("a 429 is not retried before its Retry-After", async (t) => {
        reset();
        rateLimitedFor = 3600;
        lists.set("ads", { version: "v1", body: "a.example.com" });
        t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
        const source = new ApiBlocklistSource(url);

        assert.equal((await source.getCategoryDomains("ads")).size, 0);
        rateLimitedFor = null;

        // past the usual 5 minute backoff, but inside the hour asked for
        t.mock.timers.setTime(Date.now() + 10 * 60 * 1000);
        assert.equal((await source.getCategoryDomains("ads")).size, 0);
        assert.equal(requests.length, 1);

        t.mock.timers.setTime(Date.now() + 60 * 60 * 1000);
        assert.equal((await source.getCategoryDomains("ads")).size, 1);
    });
});
