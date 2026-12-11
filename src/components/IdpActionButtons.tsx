"use client";

import { EntityActionButtons } from "@app/components/EntityActions";
import { useAdminIdpActions } from "@app/hooks/useAdminIdpActions";
import { useIdpContext } from "@app/hooks/useIdpContext";
import { useOrgIdpActions } from "@app/hooks/useOrgIdpActions";
import { useRouter } from "next/navigation";

/** The IdP page's actions: org IdP actions on an org page, admin ones otherwise. */
export default function IdpActionButtons() {
    const { orgId } = useIdpContext();
    return orgId ? (
        <OrgIdpActionButtons orgId={orgId} />
    ) : (
        <AdminIdpActionButtons />
    );
}

function OrgIdpActionButtons({ orgId }: { orgId: string }) {
    const { idp, idpId } = useIdpContext();
    const router = useRouter();

    const { getActions, dialogs } = useOrgIdpActions({
        onRemoved: () => router.push(`/${orgId}/settings/idp`)
    });

    return (
        <>
            <EntityActionButtons
                actions={getActions({
                    idpId,
                    name: idp.idp.name,
                    orgId,
                    sharedWithOrgs: idp.sharedWithOrgs ?? []
                })}
            />
            {dialogs}
        </>
    );
}

function AdminIdpActionButtons() {
    const { idp, idpId } = useIdpContext();
    const router = useRouter();

    const { getActions, dialogs } = useAdminIdpActions({
        onDeleted: () => router.push(`/admin/idp`)
    });

    return (
        <>
            <EntityActionButtons
                actions={getActions({ idpId, name: idp.idp.name })}
            />
            {dialogs}
        </>
    );
}
