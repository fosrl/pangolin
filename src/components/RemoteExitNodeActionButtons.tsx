"use client";

import { EntityActionButtons } from "@app/components/EntityActions";
import { useRemoteExitNodeActions } from "@app/hooks/useRemoteExitNodeActions";
import { useRemoteExitNodeContext } from "@app/hooks/useRemoteExitNodeContext";
import { useParams, useRouter } from "next/navigation";

export default function RemoteExitNodeActionButtons() {
    const { remoteExitNode } = useRemoteExitNodeContext();
    const { orgId } = useParams<{ orgId: string }>();
    const router = useRouter();

    const { getActions, dialogs } = useRemoteExitNodeActions({
        onDeleted: () => router.push(`/${orgId}/settings/remote-exit-nodes`)
    });

    return (
        <>
            <EntityActionButtons
                actions={getActions({
                    id: remoteExitNode.remoteExitNodeId,
                    name: remoteExitNode.name,
                    orgId
                })}
            />
            {dialogs}
        </>
    );
}
