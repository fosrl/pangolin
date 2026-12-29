import {
    db,
    primaryDb,
    newts,
    blueprints,
    Blueprint,
    siteResources,
    roleSiteResources,
    userSiteResources,
    clientSiteResources
} from "@server/db";
import { Config, ConfigSchema, isTargetsOnlyResource } from "./types";
import {
    PublicResourcesResults,
    updatePublicResources
} from "./publicResources";
import { fromError } from "zod-validation-error";
import { describeDbError, withRetry } from "@server/lib/dbRetry";
import logger from "@server/logger";
import { sites } from "@server/db";
import { eq, and, isNotNull } from "drizzle-orm";
import {
    addTargets as addProxyTargets,
    sendBrowserGatewayTargets
} from "@server/routers/newt/targets";
import {
    ClientResourcesResults,
    updatePrivateResources
} from "./privateResources";
import {
    updateResourcePolicies,
    type ResourcePoliciesResults
} from "./resourcePolicies";
import { invalidateVerifySessionCache } from "@server/lib/verifySessionCache";
import {
    getExitNodeScopeForOrg,
    getExitNodeScopeForResources,
    getExitNodeScopeForSiteResources,
    mergeExitNodeScopes,
    notifyTraefikConfigChanged
} from "@server/lib/traefik/configUpdates";
import { BlueprintSource } from "@server/routers/blueprints/types";
import { stringify as stringifyYaml } from "yaml";
import { generateName } from "@server/db/names";
import { invalidateResourceRequestLoggingCache } from "@server/lib/resourceRequestLogging";
import {
    handleMessagingForUpdatedSiteResource,
    rebuildClientAssociationsFromSiteResource,
    waitForSiteResourceRebuildIdle
} from "../rebuildClientAssociations";
import { publishListenerChange } from "../rawResourceListeners";
import { listenableTargets } from "../rawResourceRules";

type ApplyBlueprintArgs = {
    orgId: string;
    configData: unknown;
    name?: string;
    siteId?: number;
    source?: BlueprintSource;
};

export async function applyBlueprint({
    orgId,
    configData,
    siteId,
    name,
    source = "API"
}: ApplyBlueprintArgs): Promise<Blueprint> {
    let blueprintSucceeded: boolean = false;
    let blueprintMessage = "";
    let error: any | null = null;

    try {
        const validationResult = ConfigSchema.safeParse(configData);
        if (!validationResult.success) {
            throw new Error(fromError(validationResult.error).toString());
        }

        const config: Config = validationResult.data;

        let publicResourcesResults: PublicResourcesResults = [];
        let privateResourcesResults: ClientResourcesResults = [];
        let policiesResults: ResourcePoliciesResults = [];

        // A deadlock or dropped connection rolls the whole transaction back,
        // so it is safe to run it again from the start. This matters most
        // right after a newt connects, when it is also reporting health
        // check status for the same targets.
        await withRetry(async () => {
            publicResourcesResults = [];
            privateResourcesResults = [];

            await db.transaction(async (trx) => {
                policiesResults = await updateResourcePolicies(
                    orgId,
                    config,
                    trx
                );

                publicResourcesResults = await updatePublicResources(
                    orgId,
                    config,
                    trx,
                    siteId
                );
                privateResourcesResults = await updatePrivateResources(
                    orgId,
                    config,
                    trx,
                    siteId
                );
            });
        }, `apply blueprint for org ${orgId}`);

        // Blueprints from a site's Docker labels don't go through the API, so
        // drop the org's cached verifySession reads here. Only when it holds
        // public resources or policies, which are what verifySession reads.
        if (publicResourcesResults.length > 0 || policiesResults.length > 0) {
            void invalidateVerifySessionCache({ orgId });
        }

        // A blueprint can only touch the org's own sites, so every exit node
        // those sites are on covers it, plus whatever the touched resources
        // add on top (inference resources are served on every node).
        notifyTraefikConfigChanged(
            Promise.all([
                getExitNodeScopeForOrg(orgId),
                getExitNodeScopeForResources(
                    publicResourcesResults.map(
                        (r) => r.proxyResource.resourceId
                    )
                ),
                getExitNodeScopeForSiteResources(
                    privateResourcesResults.map(
                        (r) => r.newSiteResource.siteResourceId
                    )
                )
            ]).then((scopes) => mergeExitNodeScopes(...scopes)),
            `blueprint applied for org ${orgId}`
        );

        // Push updates to newts/clients only after the transaction has
        // committed. Doing this while the transaction is still open can
        // race with the writes (e.g. newts requesting config before the
        // new targets/resources are actually visible), leaving them out
        // of sync until manually toggled.

        // We need to update the targets on the newts from the successfully updated information
        for (const result of publicResourcesResults) {
            await invalidateResourceRequestLoggingCache(
                result.proxyResource.resourceId
            );

            if (result.listenerChange) {
                await publishListenerChange(result.listenerChange);
            }

            for (const target of result.targetsToUpdate) {
                // read from the primary: this determines whether/how we push
                // the just-created target to the newt, so a lagging replica
                // returning stale or missing data here would silently skip
                // the push
                const [site] = await primaryDb
                    .select()
                    .from(sites)
                    .innerJoin(newts, eq(sites.siteId, newts.siteId))
                    .where(
                        and(
                            eq(sites.siteId, target.siteId),
                            eq(sites.orgId, orgId),
                            eq(sites.type, "newt"),
                            isNotNull(sites.pubKey)
                        )
                    )
                    .limit(1);

                if (site) {
                    logger.debug(
                        `Updating target ${target.targetId} on site ${site.sites.siteId}`
                    );

                    // see if you can find a matching target health check from the healthchecksToUpdate array
                    const matchingHealthcheck =
                        result.healthchecksToUpdate.find(
                            (hc) => hc.targetId === target.targetId
                        );

                    // The DB writes for all resources have already committed
                    // by this point, so a push failure for one target (e.g.
                    // a newt rejecting a malformed health check) must not
                    // abort pushing the rest, and must not mark the whole
                    // blueprint as failed when the config was actually
                    // persisted successfully.
                    try {
                        if (["http", "tcp", "udp"].includes(target.mode)) {
                            await addProxyTargets(
                                site.newt.newtId,
                                // a toggle has just sent every target above
                                result.listenerChange
                                    ? []
                                    : listenableTargets(result.proxyResource, [
                                          target
                                      ]),
                                matchingHealthcheck
                                    ? [matchingHealthcheck]
                                    : [],
                                result.proxyResource.mode === "udp"
                                    ? "udp"
                                    : "tcp",
                                site.newt.version
                            );
                        } else if (
                            ["ssh", "rdp", "vnc"].includes(target.mode)
                        ) {
                            await sendBrowserGatewayTargets(
                                site.newt.newtId,
                                [target],
                                site.newt.version
                            );
                        }
                    } catch (e) {
                        logger.error(
                            `Failed to push target ${target.targetId} to newt on site ${site.sites.siteId}. Error: ${e}`
                        );
                    }
                }
            }
        }

        logger.debug(
            `Successfully updated public resources for org ${orgId}: ${JSON.stringify(publicResourcesResults)}`
        );

        // We need to update the targets on the newts from the successfully updated information
        for (const result of privateResourcesResults) {
            rebuildClientAssociationsFromSiteResource(result.newSiteResource)
                .then(() =>
                    waitForSiteResourceRebuildIdle(
                        result.newSiteResource.siteResourceId
                    )
                )
                .then(() =>
                    handleMessagingForUpdatedSiteResource(
                        result.oldSiteResource,
                        result.newSiteResource,
                        result.oldSites.map((s) => s.siteId),
                        result.newSites.map((s) => s.siteId)
                    )
                )
                .catch((e) => {
                    logger.error(
                        `Failed to rebuild and handle messaging for site resource ${result.newSiteResource.siteResourceId}. Error: ${e}`
                    );
                });
        }

        logger.debug(
            `Successfully updated private resources for org ${orgId}: ${JSON.stringify(privateResourcesResults)}`
        );

        blueprintSucceeded = true;
        blueprintMessage = "Blueprint applied successfully";
    } catch (err) {
        blueprintSucceeded = false;
        // drizzle's message is only the query text; add the Postgres reason
        const reason = (err as any)?.cause ? ` (${describeDbError(err)})` : "";
        blueprintMessage = `Blueprint applied with errors: ${err}${reason}`;
        logger.warn(`Org ${orgId} blueprint apply issues: ${blueprintMessage}`);
        error = err;
    }

    let blueprint: Blueprint | null = null;
    await db.transaction(async (trx) => {
        const newBlueprint = await trx
            .insert(blueprints)
            .values({
                orgId,
                name: name ?? generateName(),
                contents: stringifyYaml(configData),
                createdAt: Math.floor(Date.now() / 1000),
                succeeded: blueprintSucceeded,
                message: blueprintMessage,
                source
            })
            .returning();

        blueprint = newBlueprint[0];
    });

    if (!blueprint || (source !== "UI" && !blueprintSucceeded)) {
        //             ^^^^^^^^^^^^^^^ The UI considers a failed blueprint as a valid response
        throw error ?? "Unknown Server Error";
    }

    return blueprint;
}
