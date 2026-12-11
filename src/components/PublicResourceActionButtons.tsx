"use client";

import { EntityActionButtons } from "@app/components/EntityActions";
import { useResourceActions } from "@app/hooks/useResourceActions";
import { useResourceContext } from "@app/hooks/useResourceContext";
import { useRouter } from "next/navigation";

export default function PublicResourceActionButtons() {
    const { resource } = useResourceContext();
    const router = useRouter();

    const { getActions, dialogs } = useResourceActions({
        kind: "public",
        onDeleted: () =>
            router.push(`/${resource.orgId}/settings/resources/public`)
    });

    return (
        <>
            <EntityActionButtons
                actions={getActions({
                    id: resource.resourceId,
                    nice: resource.niceId,
                    name: resource.name,
                    orgId: resource.orgId
                })}
            />
            {dialogs}
        </>
    );
}
