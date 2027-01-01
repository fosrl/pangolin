import { db, idp, idpOidcConfig, idpOrg } from "@server/db";
import { and, eq } from "drizzle-orm";

export type EntraIdp = { idpId: number; name: string };

export async function listEntraIdpsForOrg(orgId: string): Promise<EntraIdp[]> {
    return db
        .select({ idpId: idp.idpId, name: idp.name })
        .from(idpOrg)
        .innerJoin(idp, eq(idp.idpId, idpOrg.idpId))
        .innerJoin(idpOidcConfig, eq(idpOidcConfig.idpId, idp.idpId))
        .where(
            and(
                eq(idpOrg.orgId, orgId),
                eq(idp.type, "oidc"),
                eq(idpOidcConfig.variant, "azure")
            )
        );
}
