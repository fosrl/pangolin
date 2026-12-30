import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { db, orgs } from "@server/db";
import { eq } from "drizzle-orm";
import { createTestOrg, deleteTestOrg } from "@test/db";
import { forgetOrgIpv6Prefix, getOrgIpv6Prefix } from "./orgIpv6Prefix";

let withPrefix: string;
let withoutPrefix: string;

before(async () => {
    withPrefix = await createTestOrg();
    withoutPrefix = await createTestOrg();
    await db
        .update(orgs)
        .set({ ipv6Prefix: "fd00:1:2:3:4:5::/96" })
        .where(eq(orgs.orgId, withPrefix));
});

after(async () => {
    await deleteTestOrg(withPrefix);
    await deleteTestOrg(withoutPrefix);
    await forgetOrgIpv6Prefix(withPrefix);
    await forgetOrgIpv6Prefix(withoutPrefix);
});

test("an org's IPv6 prefix is read from its row", async () => {
    assert.equal(await getOrgIpv6Prefix(withPrefix), "fd00:1:2:3:4:5::/96");
});

test("an org without a prefix has IPv6 over the tunnel off", async () => {
    assert.equal(await getOrgIpv6Prefix(withoutPrefix), null);
    // the cached "no prefix" answer stays null too
    assert.equal(await getOrgIpv6Prefix(withoutPrefix), null);
});

test("a forgotten prefix is read again", async () => {
    assert.equal(await getOrgIpv6Prefix(withPrefix), "fd00:1:2:3:4:5::/96");
    await db
        .update(orgs)
        .set({ ipv6Prefix: null })
        .where(eq(orgs.orgId, withPrefix));
    await forgetOrgIpv6Prefix(withPrefix);
    assert.equal(await getOrgIpv6Prefix(withPrefix), null);
});
