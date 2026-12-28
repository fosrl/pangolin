"use client";

import { EntityActionButtons } from "@app/components/EntityActions";
import { userOrgUserContext } from "@app/hooks/useOrgUserContext";
import { useOrgUserActions } from "@app/hooks/useOrgUserActions";
import { useRouter } from "next/navigation";

export default function OrgUserActionButtons() {
    const { orgUser } = userOrgUserContext();
    const router = useRouter();

    const { getActions, dialogs } = useOrgUserActions({
        onRemoved: (removedSelf) =>
            router.push(
                removedSelf ? "/" : `/${orgUser.orgId}/settings/access/users`
            )
    });

    return (
        <>
            <EntityActionButtons
                actions={getActions({
                    id: orgUser.userId ?? "",
                    orgId: orgUser.orgId,
                    email: orgUser.email,
                    name: orgUser.name,
                    username: orgUser.username ?? "",
                    idpId: orgUser.idpId,
                    isOwner: orgUser.isOwner
                })}
            />
            {dialogs}
        </>
    );
}
