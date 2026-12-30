/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import { and, eq, inArray, isNotNull } from "drizzle-orm";
import {
    db,
    domainNamespaces,
    orgs,
    primaryDb,
    resources,
    SiteResource,
    siteNetworks,
    siteResources
} from "@server/db";
import logger from "@server/logger";
import { isOrgGrandfatheredForProvidedDomains } from "@server/lib/billing/providedDomains";
import {
    getExitNodeScopeForResources,
    getExitNodeScopeForSiteResources,
    mergeExitNodeScopes,
    notifyTraefikConfigChanged
} from "@server/lib/traefik/configUpdates";
import {
    handleMessagingForUpdatedSiteResource,
    rebuildClientAssociationsFromSiteResource,
    waitForSiteResourceRebuildIdle
} from "@server/lib/rebuildClientAssociations";

export type ProvidedDomainResource = {
    name: string;
    fullDomain: string;
};

function providedDomainIds() {
    return db
        .select({ domainId: domainNamespaces.domainId })
        .from(domainNamespaces)
        .where(isNotNull(domainNamespaces.domainId));
}

/**
 * The enabled resources, public and private, that stop working when this org
 * loses provided domains. Empty for orgs that keep them without a plan.
 */
export async function listEnabledProvidedDomainResources(
    orgId: string
): Promise<ProvidedDomainResource[]> {
    if (await isOrgGrandfatheredForProvidedDomains(orgId)) return [];

    const publicRows = await db
        .select({ name: resources.name, fullDomain: resources.fullDomain })
        .from(resources)
        .where(
            and(
                eq(resources.orgId, orgId),
                eq(resources.enabled, true),
                inArray(resources.domainId, providedDomainIds())
            )
        );
    const privateRows = await db
        .select({
            name: siteResources.name,
            fullDomain: siteResources.fullDomain
        })
        .from(siteResources)
        .where(
            and(
                eq(siteResources.orgId, orgId),
                eq(siteResources.enabled, true),
                isNotNull(siteResources.fullDomain),
                inArray(siteResources.domainId, providedDomainIds())
            )
        );

    return [...publicRows, ...privateRows].map((r) => ({
        name: r.name,
        fullDomain: r.fullDomain ?? ""
    }));
}

/** The orgs billed through this one, itself included. */
export async function getOrgIdsBilledTo(
    billingOrgId: string
): Promise<string[]> {
    const rows = await db
        .select({ orgId: orgs.orgId })
        .from(orgs)
        .where(eq(orgs.billingOrgId, billingOrgId));
    return [...new Set([billingOrgId, ...rows.map((r) => r.orgId)])];
}

/**
 * Disables every resource of the org that uses a provided domain. The domain
 * stays on the resource, so nobody else can take the name, and the update
 * routes refuse to enable it until it moves to another domain or the org is
 * on a paid plan again.
 */
export async function disableProvidedDomainResources(
    orgId: string
): Promise<ProvidedDomainResource[]> {
    if (await isOrgGrandfatheredForProvidedDomains(orgId)) {
        logger.debug(
            `Org ${orgId} keeps provided domains without a plan, leaving its resources enabled`
        );
        return [];
    }

    const disabledPublic = await disablePublicResources(orgId);
    const disabledPrivate = await disablePrivateResources(orgId);
    const disabled = [...disabledPublic, ...disabledPrivate];

    logger.info(
        `Disabled ${disabled.length} resource(s) using a provided domain for org ${orgId}`
    );
    return disabled;
}

async function disablePublicResources(
    orgId: string
): Promise<ProvidedDomainResource[]> {
    const rows = await primaryDb
        .select({ resourceId: resources.resourceId })
        .from(resources)
        .where(
            and(
                eq(resources.orgId, orgId),
                eq(resources.enabled, true),
                inArray(resources.domainId, providedDomainIds())
            )
        );
    if (rows.length === 0) return [];
    const resourceIds = rows.map((r) => r.resourceId);

    // whether a resource's certificate is on every node depends on it being
    // enabled, so the nodes are looked up before it is disabled as well
    const scopeBefore = await getExitNodeScopeForResources(resourceIds);

    const updated = await db
        .update(resources)
        .set({ enabled: false })
        .where(inArray(resources.resourceId, resourceIds))
        .returning({ name: resources.name, fullDomain: resources.fullDomain });

    notifyTraefikConfigChanged(
        getExitNodeScopeForResources(resourceIds).then((after) =>
            mergeExitNodeScopes(scopeBefore, after)
        ),
        `provided domain resources of org ${orgId} disabled`
    );

    return updated.map((r) => ({
        name: r.name,
        fullDomain: r.fullDomain ?? ""
    }));
}

async function disablePrivateResources(
    orgId: string
): Promise<ProvidedDomainResource[]> {
    const existing = await primaryDb
        .select()
        .from(siteResources)
        .where(
            and(
                eq(siteResources.orgId, orgId),
                eq(siteResources.enabled, true),
                // a resource that left http mode can still have a domainId
                isNotNull(siteResources.fullDomain),
                inArray(siteResources.domainId, providedDomainIds())
            )
        );
    if (existing.length === 0) return [];
    const siteResourceIds = existing.map((r) => r.siteResourceId);

    const scopeBefore = await getExitNodeScopeForSiteResources(siteResourceIds);

    const updated = await db
        .update(siteResources)
        .set({ enabled: false })
        .where(inArray(siteResources.siteResourceId, siteResourceIds))
        .returning();

    notifyTraefikConfigChanged(
        getExitNodeScopeForSiteResources(siteResourceIds).then((after) =>
            mergeExitNodeScopes(scopeBefore, after)
        ),
        `provided domain site resources of org ${orgId} disabled`
    );

    // updating connected sites and clients can take a while, so the caller
    // (a billing webhook) doesn't wait for it
    void updateSitesAndClients(existing, updated);

    return updated.map((r) => ({
        name: r.name,
        fullDomain: r.fullDomain ?? ""
    }));
}

async function updateSitesAndClients(
    existing: SiteResource[],
    updated: SiteResource[]
): Promise<void> {
    for (const after of updated) {
        const before = existing.find(
            (r) => r.siteResourceId === after.siteResourceId
        );
        try {
            const siteIds = after.networkId
                ? (
                      await primaryDb
                          .select({ siteId: siteNetworks.siteId })
                          .from(siteNetworks)
                          .where(eq(siteNetworks.networkId, after.networkId))
                  ).map((s) => s.siteId)
                : [];
            await rebuildClientAssociationsFromSiteResource(after);
            await waitForSiteResourceRebuildIdle(after.siteResourceId);
            await handleMessagingForUpdatedSiteResource(
                before,
                after,
                siteIds,
                siteIds
            );
        } catch (error) {
            logger.error(
                `Failed to update sites and clients after disabling site resource ${after.siteResourceId}:`,
                error
            );
        }
    }
}
