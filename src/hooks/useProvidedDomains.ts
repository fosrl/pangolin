import { useQuery } from "@tanstack/react-query";
import { build } from "@server/build";
import { isGrandfatheredForProvidedDomains } from "@server/lib/billing/providedDomainRules";
import { TierFeature, tierMatrix } from "@server/lib/billing/tierMatrix";
import { domainQueries } from "@app/lib/queries";
import { usePaidStatus } from "./usePaidStatus";
import { useSubscriptionStatusContext } from "./useSubscriptionStatusContext";
import { useUserContext } from "./useUserContext";

/**
 * Whether the org can use provided domains (visitmy.app and the like), which
 * need a paid plan on Pangolin Cloud. The server decides for real, see
 * server/lib/billing/providedDomains.ts.
 */
export function useProvidedDomains() {
    const { user } = useUserContext();
    const { hasSaasSubscription } = usePaidStatus();
    const subscription = useSubscriptionStatusContext();

    const needsPlan =
        build === "saas" &&
        !isGrandfatheredForProvidedDomains(user.dateCreated);
    const hasPlan = hasSaasSubscription(
        tierMatrix[TierFeature.DomainNamespaces]
    );
    const locked = needsPlan && !hasPlan;

    const { data: providedDomains = [] } = useQuery({
        ...domainQueries.providedDomains(),
        enabled: locked
    });

    return {
        /** the plan doesn't include provided domains */
        locked,
        /** included for now, but only because of the trial */
        endsWithTrial: needsPlan && hasPlan && !!subscription?.isTrial,
        /** the domain is a provided one that the plan doesn't include */
        isLockedDomain: (domainId: string | null | undefined) =>
            locked &&
            !!domainId &&
            providedDomains.some((d) => d.domainId === domainId)
    };
}
