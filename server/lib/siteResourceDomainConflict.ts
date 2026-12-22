import { db, siteResources, type Transaction } from "@server/db";
import { and, eq, ne, type SQL } from "drizzle-orm";

type SiteResourceDomainDb = typeof db | Transaction;

/**
 * Checks whether another site resource already claims `fullDomain` in the same
 * domain namespace. Inference and non-inference (e.g. HTTP) site resources are
 * allowed to share a `fullDomain`, whereas two resources of the same kind may
 * not.
 */
export async function findConflictingSiteResourceDomain(params: {
    executor?: SiteResourceDomainDb;
    fullDomain: string;
    isInference: boolean;
    orgId?: string;
    excludeSiteResourceId?: number;
}): Promise<{ siteResourceId: number } | undefined> {
    const {
        executor = db,
        fullDomain,
        isInference,
        orgId,
        excludeSiteResourceId
    } = params;

    const conditions: SQL[] = [
        eq(siteResources.fullDomain, fullDomain),
        // Inference and non-inference site resources may share a fullDomain,
        // so only check against existing rows in the same mode namespace.
        isInference
            ? eq(siteResources.mode, "inference")
            : ne(siteResources.mode, "inference")
    ];

    if (orgId !== undefined) {
        conditions.push(eq(siteResources.orgId, orgId));
    }
    if (excludeSiteResourceId !== undefined) {
        conditions.push(
            ne(siteResources.siteResourceId, excludeSiteResourceId)
        );
    }

    const [conflict] = await executor
        .select({ siteResourceId: siteResources.siteResourceId })
        .from(siteResources)
        .where(and(...conditions))
        .limit(1);

    return conflict;
}
