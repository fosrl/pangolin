"use client";

import { EntityActionButtons } from "@app/components/EntityActions";
import { useSiteActions } from "@app/hooks/useSiteActions";
import { useSiteContext } from "@app/hooks/useSiteContext";
import { useRouter } from "next/navigation";

export default function SiteActionButtons() {
    const { site } = useSiteContext();
    const router = useRouter();

    const { getActions, dialogs } = useSiteActions({
        onDeleted: () => router.push(`/${site.orgId}/settings/sites`)
    });

    return (
        <>
            <EntityActionButtons
                actions={getActions({
                    id: site.siteId,
                    nice: site.niceId,
                    name: site.name,
                    orgId: site.orgId,
                    type: site.type
                })}
            />
            {dialogs}
        </>
    );
}
