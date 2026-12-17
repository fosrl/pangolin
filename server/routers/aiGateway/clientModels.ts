import {
    parseCapabilities,
    type AiCapability
} from "@server/lib/aiCapabilities";
import type { AiGatewayResourceType } from "@server/lib/aiGatewayTrust";
import { expandProviderModels } from "@server/lib/aiModelDiscovery";
import { resolveTarget } from "@server/routers/aiGateway/pipeline";
import {
    buildDiscoveryProviders,
    loadProviderModelLists
} from "@server/routers/aiGateway/v1Models";

export type ClientModel = {
    id: string;
    name: string;
    /**
     * What the model's provider can serve through the gateway, so the
     * dashboard can tell which client API reaches this model.
     */
    capabilities: AiCapability[];
};

/**
 * The concrete models an inference resource permits, for configs of AI clients
 * that need real model ids. Wildcard allows are expanded from the model catalog
 * and block lists are applied, as in the gateway's own `GET /v1/models`. A model
 * that several providers serve is returned once per provider.
 */
export async function listClientModels(
    host: string | null,
    resourceType: AiGatewayResourceType
): Promise<ClientModel[]> {
    const target = host ? await resolveTarget(host, resourceType) : null;
    if (!target) {
        return [];
    }

    const capabilitiesByProvider = new Map(
        target.attachments.map(
            ({ provider }) =>
                [
                    provider.providerId,
                    parseCapabilities(provider.capabilities)
                ] as const
        )
    );
    const lists = await loadProviderModelLists([
        ...capabilitiesByProvider.keys()
    ]);

    return buildDiscoveryProviders(
        target.attachments,
        target.resourceListsByProvider,
        lists
    ).flatMap((provider) =>
        expandProviderModels(provider).map((model) => ({
            id: model.id,
            name: model.display_name,
            capabilities: capabilitiesByProvider.get(provider.providerId) ?? []
        }))
    );
}
