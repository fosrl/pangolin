import { after, test } from "node:test";
import assert from "node:assert/strict";
import { db, dnsRecords, domains } from "@server/db";
import { eq, inArray } from "drizzle-orm";
import {
    configManagedDomains,
    copyInConfig,
    upsertConfigDomain
} from "./copyInConfig";
import { testId } from "@test/db";

const domainsConfig = {
    domain1: { base_domain: "Example.COM", cert_resolver: "letsencrypt" },
    domain2: { base_domain: "other.example.org", prefer_wildcard_cert: true }
} as any;

test("configManagedDomains lists the domains from config.yml", () => {
    assert.deepEqual(configManagedDomains({ domains: domainsConfig }), [
        {
            domainId: "domain1",
            type: "wildcard",
            baseDomain: "example.com",
            certResolver: "letsencrypt",
            preferWildcardCert: null
        },
        {
            domainId: "domain2",
            type: "wildcard",
            baseDomain: "other.example.org",
            certResolver: null,
            preferWildcardCert: true
        }
    ]);
    assert.deepEqual(configManagedDomains({}), []);
});

test("disable_config_managed_domains manages no domains, so existing ones get removed", () => {
    assert.deepEqual(
        configManagedDomains({
            domains: domainsConfig,
            flags: { disable_config_managed_domains: true } as any
        }),
        []
    );
});

// Runs the real copyInConfig against the dev database with the real config,
// which is what every server start does. A config-managed domain that isn't
// in config.yml must go, with its DNS records; a UI-managed one must stay.
const staleConfigDomain = testId("config-domain");
const uiDomain = testId("ui-domain");
const nsDomain = testId("ns-domain");

after(async () => {
    await db
        .delete(domains)
        .where(
            inArray(domains.domainId, [staleConfigDomain, uiDomain, nsDomain])
        );
});

test("copyInConfig removes config-managed domains that left config.yml", async () => {
    await db.insert(domains).values([
        {
            domainId: staleConfigDomain,
            baseDomain: `${staleConfigDomain}.example.com`,
            configManaged: true,
            type: "wildcard",
            verified: true
        },
        {
            domainId: uiDomain,
            baseDomain: `${uiDomain}.example.org`,
            configManaged: false,
            type: "ns",
            verified: true
        }
    ]);
    await db.insert(dnsRecords).values([
        {
            domainId: staleConfigDomain,
            recordType: "A",
            baseDomain: `${staleConfigDomain}.example.com`,
            value: "Server IP Address",
            verified: true
        },
        {
            domainId: uiDomain,
            recordType: "NS",
            baseDomain: `${uiDomain}.example.org`,
            value: "ns1.example.org",
            verified: true
        }
    ]);

    await copyInConfig();

    const ours = [staleConfigDomain, uiDomain];
    const remainingDomains = await db
        .select({ domainId: domains.domainId })
        .from(domains)
        .where(inArray(domains.domainId, ours));
    assert.deepEqual(
        remainingDomains.map((d) => d.domainId),
        [uiDomain]
    );

    const remainingRecords = await db
        .select({ domainId: dnsRecords.domainId })
        .from(dnsRecords)
        .where(inArray(dnsRecords.domainId, ours));
    assert.deepEqual(
        remainingRecords.map((r) => r.domainId),
        [uiDomain]
    );
});

async function readDomain(domainId: string) {
    const [domain] = await db
        .select()
        .from(domains)
        .where(eq(domains.domainId, domainId));
    const records = await db
        .select()
        .from(dnsRecords)
        .where(eq(dnsRecords.domainId, domainId));
    return {
        domain: domain!,
        records: records.map((r) => [r.recordType, r.value, r.verified]).sort()
    };
}

test("upsertConfigDomain keeps an NS domain's verification across restarts", async () => {
    const config = {
        domainId: nsDomain,
        type: "ns" as const,
        baseDomain: `${nsDomain}.example.com`,
        certResolver: null,
        preferWildcardCert: null
    };
    const nameservers = ["ns1.example.net", "ns2.example.net"];
    const sync = (overrides = {}, ns = nameservers) =>
        upsertConfigDomain(db, { ...config, ...overrides }, ns);
    const setState = (state: object) =>
        db.update(domains).set(state).where(eq(domains.domainId, nsDomain));
    const pending = [
        ["NS", "ns1.example.net", false],
        ["NS", "ns2.example.net", false]
    ];

    await sync();
    let { domain, records } = await readDomain(nsDomain);
    assert.equal(domain.verified, false);
    assert.equal(domain.configManaged, true);
    assert.deepEqual(records, pending);

    // failed verification is retried after a restart
    await setState({ tries: 9, failed: true, errorMessage: "no NS" });
    await sync();
    ({ domain } = await readDomain(nsDomain));
    assert.deepEqual(
        [domain.tries, domain.failed, domain.errorMessage],
        [0, false, null]
    );

    await setState({ verified: true });
    await db
        .update(dnsRecords)
        .set({ verified: true })
        .where(eq(dnsRecords.domainId, nsDomain));
    await sync();
    ({ domain, records } = await readDomain(nsDomain));
    assert.equal(domain.verified, true);
    assert.deepEqual(
        records.map((r) => r[2]),
        [true, true]
    );

    // new nameservers need verifying again
    await sync({}, ["ns3.example.net"]);
    ({ domain, records } = await readDomain(nsDomain));
    assert.equal(domain.verified, false);
    assert.deepEqual(records, [["NS", "ns3.example.net", false]]);

    // and switching back to wildcard restores the A records
    await sync({ type: "wildcard" });
    ({ domain, records } = await readDomain(nsDomain));
    assert.equal(domain.type, "wildcard");
    assert.equal(domain.verified, true);
    assert.deepEqual(records, [
        ["A", "Server IP Address", true],
        ["A", "Server IP Address", true]
    ]);
});
