/**
 * Provided domains (the domain namespaces, e.g. visitmy.app) are a paid
 * feature on Pangolin Cloud. These are the pure decisions, with no DB lookup,
 * so the dashboard can use them and they can be tested directly.
 */

/** Users who signed up by this date keep provided domains without a plan. */
const GRANDFATHERED_UNTIL = new Date("2026-04-13");

export function isGrandfatheredForProvidedDomains(
    userDateCreated: string | null | undefined
): boolean {
    return (
        !!userDateCreated && new Date(userDateCreated) <= GRANDFATHERED_UNTIL
    );
}

type DomainState = {
    domainId?: string | null;
    subdomain?: string | null;
    enabled?: boolean;
};

/**
 * The domain a resource update has to be allowed to use, or null when the
 * update doesn't need checking. Choosing a domain and enabling a resource are
 * checked. Saving a resource that keeps its domain isn't, so one that was
 * disabled at the end of a trial can still be renamed or edited (the
 * dashboard's forms send every field).
 */
export function domainToCheckOnUpdate(
    update: DomainState,
    current: DomainState
): string | null {
    const domainId = update.domainId ?? current.domainId;
    if (!domainId) return null;

    const movesDomain =
        !!update.domainId &&
        (update.domainId !== current.domainId ||
            (update.subdomain ?? null) !== (current.subdomain ?? null));
    const enables = update.enabled === true && !current.enabled;

    return movesDomain || enables ? domainId : null;
}
