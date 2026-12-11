import type { Idp, IdpOidcConfig, idpOrg } from "@server/db";
import type {
    IDPAPIVariant,
    RedactedIDPAPIConfig
} from "@app/lib/idpApiConfig";
import { createContext } from "react";

/** An IdP as the settings tabs see it, from `GET /idp/:idpId` or `GET /org/:orgId/idp/:idpId`. */
export type IdpDetails = {
    idp: Omit<Idp, "apiConfig"> & { apiConfig: RedactedIDPAPIConfig | null };
    idpOidcConfig: IdpOidcConfig | null;
    /** Org IdPs only: this org's policy (mappings, auto-provision, sync state). */
    idpOrg?: typeof idpOrg.$inferSelect | null;
    /** Org IdPs only: the org's redirect URL (may differ from the dashboard one). */
    redirectUrl?: string;
    /** Org IdPs only: the other orgs this IdP is shared with. */
    sharedWithOrgs?: { orgId: string; orgName: string }[];
};

export type IdpContextType = {
    idp: IdpDetails;
    idpId: number;
    /** Set for an org IdP, `undefined` for a global (server admin) IdP. */
    orgId?: string;
    variant: IDPAPIVariant;
    /** `/idp/:idpId` or `/org/:orgId/idp/:idpId`: the API routes of this IdP. */
    apiBase: string;
    /** Dashboard path of this IdP's settings, for links between tabs. */
    settingsPath: string;
};

const IdpContext = createContext<IdpContextType | undefined>(undefined);

export default IdpContext;
