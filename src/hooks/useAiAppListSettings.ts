"use client";

import { useAiAppListContext } from "@app/hooks/useAiAppListContext";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { toast } from "@app/hooks/useToast";
import type {
    AiGuardrailAction,
    AiPiiDetector,
    AiRegexRule
} from "@app/lib/aiAppCatalog";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import type {
    AiAppListRouting,
    UpdateAiAppListResponse
} from "@server/routers/aiGovernance/types";
import type { AxiosResponse } from "axios";
import { useTranslations } from "next-intl";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";

/** The body of the update endpoint. Fields left out are reset by the server. */
export type AiAppListSettings = {
    name: string;
    description: string | null;
    apps: string[];
    secretsEnabled: boolean;
    secretsAction: AiGuardrailAction;
    piiDetectors: AiPiiDetector[];
    regexRules: AiRegexRule[];
    routing: AiAppListRouting;
    gatewaySiteResourceId: number | null;
};

/**
 * Saving for the tabs of an AI Governance. The update endpoint takes the whole
 * list, so each tab passes only the settings it owns and the rest come from
 * the list as it is now.
 */
export function useAiAppListSettings() {
    const t = useTranslations();
    const router = useRouter();
    const { orgId } = useParams<{ orgId: string }>();
    const { env } = useEnvContext();
    const api = createApiClient({ env });
    const { isPaidUser } = usePaidStatus();
    const { list, updateList } = useAiAppListContext();
    const [loading, setLoading] = useState(false);

    // Block lists are free. Regulating apps, and secrets detection within
    // that, need a paid plan.
    const regulateAllowed = isPaidUser(tierMatrix.aiGovernance);
    const secretsAllowed = isPaidUser(tierMatrix.aiSecretsDetection);
    const regulate = list.mode === "regulate";
    // An unpaid org can still open a regulate list, read only.
    const disabled = regulate && !regulateAllowed;

    async function save(changes: Partial<AiAppListSettings>) {
        const settings: AiAppListSettings = {
            name: list.name,
            description: list.description,
            apps: list.apps,
            secretsEnabled: list.secretsEnabled && secretsAllowed,
            secretsAction: list.secretsAction,
            piiDetectors: list.piiDetectors,
            regexRules: list.regexRules,
            routing: list.routing,
            gatewaySiteResourceId: list.gatewaySiteResourceId,
            ...changes
        };
        setLoading(true);
        try {
            const res = await api.post<AxiosResponse<UpdateAiAppListResponse>>(
                `/org/${orgId}/ai-app-list/${list.aiAppListId}`,
                {
                    ...settings,
                    gatewaySiteResourceId:
                        settings.routing === "gateway"
                            ? settings.gatewaySiteResourceId
                            : null
                }
            );
            updateList(res.data.data);
            toast({
                title: t("success"),
                description: t("aiAppListSaved")
            });
            router.refresh();
            return true;
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("aiAppListErrorSave"),
                description: formatAxiosError(e)
            });
            return false;
        } finally {
            setLoading(false);
        }
    }

    return {
        list,
        save,
        loading,
        regulate,
        regulateAllowed,
        secretsAllowed,
        disabled
    };
}
