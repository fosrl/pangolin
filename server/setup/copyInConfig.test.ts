import { after, test } from "node:test";
import assert from "node:assert/strict";
import { db, dnsRecords, domains } from "@server/db";
import { inArray } from "drizzle-orm";
import { configManagedDomains, copyInConfig } from "./copyInConfig";
import { testId } from "@test/db";

const domainsConfig = {
    domain1: { base_domain: "Example.COM", cert_resolver: "letsencrypt" },
    domain2: { base_domain: "other.example.org", prefer_wildcard_cert: true }
} as any;

test("configManagedDomains lists the domains from config.yml", () => {
    assert.deepEqual(configManagedDomains({ domains: domainsConfig }), [
        {
            domainId: "domain1",
            baseDomain: "example.com",
            certResolver: "letsencrypt",
            preferWildcardCert: null
        },
        {
            domainId: "domain2",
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

after(async () => {
    await db
        .delete(domains)
        .where(inArray(domains.domainId, [staleConfigDomain, uiDomain]));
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
