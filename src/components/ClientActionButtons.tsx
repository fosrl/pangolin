"use client";

import { EntityActionButtons } from "@app/components/EntityActions";
import { useClientActions } from "@app/hooks/useClientActions";
import { useClientContext } from "@app/hooks/useClientContext";
import { useRouter } from "next/navigation";

export default function ClientActionButtons() {
    const { client } = useClientContext();
    const router = useRouter();

    const { getActions, dialogs } = useClientActions({
        // The layout refetches the client and ClientProvider syncs from it.
        onChanged: () => router.refresh(),
        // Only machine clients can be deleted.
        onDeleted: () =>
            router.push(`/${client.orgId}/settings/clients/machine`)
    });

    return (
        <>
            <EntityActionButtons
                actions={getActions({
                    id: client.clientId,
                    name: client.name,
                    orgId: client.orgId,
                    userId: client.userId,
                    archived: client.archived,
                    blocked: client.blocked,
                    approvalState: client.approvalState
                })}
            />
            {dialogs}
        </>
    );
}
