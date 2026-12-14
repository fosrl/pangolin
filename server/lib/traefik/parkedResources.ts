import {
    and,
    eq,
    inArray,
    isNotNull,
    notExists,
    sql,
    type SQL
} from "drizzle-orm";
import { db, resources, sites, targets } from "@server/db";

// Modes whose resources Traefik serves over HTTPS on their own fullDomain
export const HTTPS_RESOURCE_MODES = ["http", "vnc", "ssh", "rdp"] as const;

/**
 * Matches HTTPS resources that no exit node routes yet: no enabled target on
 * a site attached to an exit node. DNS still answers for their names, so in
 * pangolin cert mode the node DNS picks for each name loads its certificate
 * (see getParkedCertDomains), and a change to one of them is signalled to
 * every node.
 *
 * Used by both getExitNodeScopeForResources (which nodes reload) and
 * queryParkedCertPlacements (which node loads each certificate), so a change
 * here changes both. See docs/traefik-config-sync.md.
 *
 * Pass the database handle the outer query runs on, so the subquery is
 * built from the same one.
 */
export function parkedResourceCondition(dbh: typeof db = db): SQL {
    return and(
        eq(resources.enabled, true),
        eq(resources.ssl, true),
        isNotNull(resources.fullDomain),
        isNotNull(resources.domainId),
        inArray(resources.mode, [...HTTPS_RESOURCE_MODES]),
        notExists(
            dbh
                .select({ one: sql`1` })
                .from(targets)
                .innerJoin(sites, eq(sites.siteId, targets.siteId))
                .where(
                    and(
                        eq(targets.resourceId, resources.resourceId),
                        eq(targets.enabled, true),
                        isNotNull(sites.exitNodeId)
                    )
                )
        )
    )!;
}
