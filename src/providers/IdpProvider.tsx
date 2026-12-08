"use client";

import IdpContext, { type IdpDetails } from "@app/contexts/idpContext";
import type { IDPAPIVariant } from "@app/lib/idpApiConfig";

type IdpProviderProps = {
    children: React.ReactNode;
    idp: IdpDetails;
    /** Set for an org IdP, omit for a global IdP. */
    orgId?: string;
};

/**
 * The IdP the settings tabs edit. It comes from the layout (server side), so
 * after a save `router.refresh()` reloads it everywhere.
 */
export function IdpProvider({ children, idp, orgId }: IdpProviderProps) {
    const idpId = idp.idp.idpId;
    const variant = (idp.idpOidcConfig?.variant ?? "oidc") as IDPAPIVariant;

    return (
        <IdpContext.Provider
            value={{
                idp,
                idpId,
                orgId,
                variant,
                apiBase: orgId ? `/org/${orgId}/idp/${idpId}` : `/idp/${idpId}`,
                settingsPath: orgId
                    ? `/${orgId}/settings/idp/${idpId}`
                    : `/admin/idp/${idpId}`
            }}
        >
            {children}
        </IdpContext.Provider>
    );
}

export default IdpProvider;
