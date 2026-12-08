"use client";

import {
    PaidFeaturesAlert,
    PaidFeaturesAlertSuppressed
} from "@app/components/PaidFeaturesAlert";
import { useIdpContext } from "@app/hooks/useIdpContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { supportsApiIntegration } from "@app/lib/idpApiConfig";
import { cn } from "@app/lib/cn";
import { build } from "@server/build";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import type { ReactNode } from "react";

/**
 * Whether this IdP's settings are locked because it's a paid feature:
 * - Org IdPs (any type) need the org's plan.
 * - Global Google and Entra ID IdPs need a license (always unlocked on saas).
 */
export function useIdpPaywalled(): boolean {
    const { idp, orgId } = useIdpContext();
    const { isPaidUser, hasEnterpriseLicense } = usePaidStatus();
    if (orgId) {
        return !isPaidUser(tierMatrix.orgOidc);
    }
    if (!supportsApiIntegration(idp.idpOidcConfig?.variant)) {
        return false;
    }
    return !(build === "saas" || hasEnterpriseLicense);
}

/**
 * The IdP can't use the API integration (directory sync, the identifier
 * migration): the IdP is locked, or the plan doesn't include the integration.
 * Same check as the integration's own settings.
 */
export function useIdpApiIntegrationPaywalled(): boolean {
    const paywalled = useIdpPaywalled();
    const { isPaidUser } = usePaidStatus();
    return paywalled || !isPaidUser(tierMatrix.idpAPIIntegration);
}

/** The one paid feature banner of a locked IdP, at the top of its pages. */
export function IdpPaywallBanner() {
    if (!useIdpPaywalled()) {
        return null;
    }
    return <PaidFeaturesAlert tiers={tierMatrix.orgOidc} />;
}

/**
 * Disables and dims everything inside while the IdP is locked, and hides the
 * paid feature banners inside it: the top banner already covers them.
 */
export function IdpPaywallFieldset({ children }: { children: ReactNode }) {
    const paywalled = useIdpPaywalled();
    return (
        <fieldset
            disabled={paywalled}
            className={cn(
                "min-w-0 border-0 p-0 m-0",
                paywalled && "opacity-50 pointer-events-none"
            )}
        >
            <PaidFeaturesAlertSuppressed.Provider value={paywalled}>
                {children}
            </PaidFeaturesAlertSuppressed.Provider>
        </fieldset>
    );
}
