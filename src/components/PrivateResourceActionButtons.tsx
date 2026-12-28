"use client";

import { EntityActionButtons } from "@app/components/EntityActions";
import { useResourceActions } from "@app/hooks/useResourceActions";
import { useSiteResourceContext } from "@app/hooks/useSiteResourceContext";
import { useRouter } from "next/navigation";

export default function PrivateResourceActionButtons() {
    const { siteResource } = useSiteResourceContext();
    const router = useRouter();

    const { getActions, dialogs } = useResourceActions({
        kind: "private",
        onDeleted: () =>
            router.push(`/${siteResource.orgId}/settings/resources/private`)
    });

    return (
        <>
            <EntityActionButtons
                actions={getActions({
                    id: siteResource.id,
                    nice: siteResource.niceId,
                    name: siteResource.name,
                    orgId: siteResource.orgId
                })}
            />
            {dialogs}
        </>
    );
}
