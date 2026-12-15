import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { certificates, db } from "@server/db";
import { inArray } from "drizzle-orm";
import config from "@server/lib/config";
import { encrypt } from "@server/lib/crypto";
import { regionalCache as cache } from "#dynamic/lib/cache";
import { testId } from "@test/db";
import {
    getValidCertificateInfoForDomains,
    getValidCertificatesForDomains,
    invalidateCertificateCache
} from "./certificates";

// Every certificate and cache key here hangs off a random test id, so
// nothing collides with real certificates in the dev database.
const id = testId("certs");
const com = `${id}.example.com`;
const org = `${id}.example.org`;
const net = `${id}.example.net`;

const now = Math.floor(Date.now() / 1000);
const past = now - 3600;
const future = now + 3600;

const insertedDomains: string[] = [];
const cacheKeys = new Set<string>();

before(async () => {
    const secret = config.getRawConfig().server.secret!;
    const row = (
        domain: string,
        expiresAt: number | null,
        wildcard = false
    ) => ({
        domain,
        expiresAt,
        wildcard,
        status: "valid",
        certFile: encrypt("cert", secret),
        keyFile: encrypt("key", secret),
        createdAt: now,
        updatedAt: now
    });
    const rows = [
        row(`fresh.${com}`, future),
        row(`unknown.${com}`, null),
        row(`old.${com}`, past),
        row(`app.${org}`, past),
        row(org, future, true),
        row(net, past, true)
    ];
    insertedDomains.push(...rows.map((r) => r.domain));
    await db.insert(certificates).values(rows);
});

after(async () => {
    await db
        .delete(certificates)
        .where(inArray(certificates.domain, insertedDomains));
    await cache.del([...cacheKeys]);
});

async function lookup(domain: string, useCache: boolean) {
    // The lookup caches what it finds under these keys
    cacheKeys.add(`cert:${domain}`);
    cacheKeys.add(`cert:*.${domain.split(".").slice(1).join(".")}`);
    const found = await getValidCertificatesForDomains(
        new Set([domain]),
        useCache
    );
    return found.map((c) => c.domain);
}

test("returns an unexpired certificate", async () => {
    assert.deepEqual(await lookup(`fresh.${com}`, false), [`fresh.${com}`]);
});

test("returns a certificate with no expiry", async () => {
    assert.deepEqual(await lookup(`unknown.${com}`, false), [`unknown.${com}`]);
});

test("does not return an expired exact certificate", async () => {
    assert.deepEqual(await lookup(`old.${com}`, false), []);
});

test("falls back to the wildcard when the exact certificate expired", async () => {
    assert.deepEqual(await lookup(`app.${org}`, false), [org]);
});

test("does not return an expired wildcard certificate", async () => {
    assert.deepEqual(await lookup(`app.${net}`, false), []);
});

test("ignores expired certificates in the cache", async () => {
    const stale = { id: 1, wildcard: false, expiresAt: past, domain: "stale" };

    cacheKeys.add(`cert:old.${com}`);
    await cache.set(`cert:old.${com}`, stale, 180);
    assert.deepEqual(await lookup(`old.${com}`, true), []);

    cacheKeys.add(`cert:*.${net}`);
    await cache.set(`cert:*.${net}`, stale, 180);
    assert.deepEqual(await lookup(`app.${net}`, true), []);
});

test("returns the decrypted certificate and key", async () => {
    cacheKeys.add(`cert:fresh.${com}`);
    cacheKeys.add(`cert:*.${com}`);
    const [found] = await getValidCertificatesForDomains(
        new Set([`fresh.${com}`]),
        true
    );
    assert.equal(found.certFile, "cert");
    assert.equal(found.keyFile, "key");
});

test("info lookup returns the certificate without its PEMs", async () => {
    cacheKeys.add(`certinfo:fresh.${com}`);
    cacheKeys.add(`certinfo:*.${com}`);
    cacheKeys.add(`certinfo:app.${org}`);
    cacheKeys.add(`certinfo:*.${org}`);
    const found = await getValidCertificateInfoForDomains(
        new Set([`fresh.${com}`, `app.${org}`, `old.${com}`])
    );
    assert.deepEqual(found.map((c) => [c.queriedDomain, c.domain]).sort(), [
        [`app.${org}`, org],
        [`fresh.${com}`, `fresh.${com}`]
    ]);
    for (const cert of found) {
        assert.equal(cert.certFile, null);
        assert.equal(cert.keyFile, null);
    }

    // Cached without the PEMs, apart from the full rows
    const cached = await cache.get(`certinfo:fresh.${com}`);
    assert.equal(cached.certFile, null);
    assert.equal(cached.keyFile, null);
});

test("info lookup is served from the cache", async () => {
    const domain = `cached.${com}`;
    cacheKeys.add(`certinfo:${domain}`);
    await cache.set(
        `certinfo:${domain}`,
        {
            id: 1,
            domain,
            queriedDomain: domain,
            wildcard: false,
            certFile: null,
            keyFile: null,
            expiresAt: future
        },
        180
    );
    const found = await getValidCertificateInfoForDomains(new Set([domain]));
    assert.deepEqual(
        found.map((c) => c.domain),
        [domain]
    );

    // and dropped from it, along with the full row
    await invalidateCertificateCache(domain);
    assert.deepEqual(
        await getValidCertificateInfoForDomains(new Set([domain])),
        []
    );
});
