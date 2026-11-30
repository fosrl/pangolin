// Helpers for tests that read and write the dev database. See docs/testing.md.
//
// Rules: insert your own rows with ids from testId(), never assume the tables
// are empty, scope every assertion to rows you created, and delete what you
// created in an after() hook. Other test files run at the same time against
// the same database.
import { randomUUID } from "node:crypto";
import { db, orgs } from "@server/db";
import { eq } from "drizzle-orm";

/**
 * A unique id for a row a test creates. The "test-" prefix makes rows left
 * behind by a crashed run easy to find.
 */
export function testId(label = "row"): string {
    return `test-${label}-${randomUUID().slice(0, 8)}`;
}

/**
 * Creates an org for one test file. Deleting it (deleteTestOrg) cascades to
 * nearly every org-scoped table: sites, resources, roles, AI providers, etc.
 */
export async function createTestOrg(): Promise<string> {
    const orgId = testId("org");
    await db.insert(orgs).values({ orgId, name: orgId });
    return orgId;
}

export async function deleteTestOrg(orgId: string): Promise<void> {
    await db.delete(orgs).where(eq(orgs.orgId, orgId));
}
