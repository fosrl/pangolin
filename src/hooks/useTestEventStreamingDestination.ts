"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";

type TestEventStreamingDestinationResponse = {
    success: boolean;
    error?: string;
};

/**
 * Sends one test event to an event streaming destination config (saved or
 * not) and reports the result in a toast.
 */
export function useTestEventStreamingDestination(orgId: string) {
    const api = createApiClient(useEnvContext());
    const t = useTranslations();
    const [testing, setTesting] = useState(false);

    async function sendTestEvent(type: string, config: unknown) {
        setTesting(true);
        try {
            const res = await api.post<{
                data: TestEventStreamingDestinationResponse;
            }>(`/org/${orgId}/event-streaming-destinations/test`, {
                type,
                config: JSON.stringify(config)
            });
            const result = res.data.data;
            if (result.success) {
                toast({
                    title: t("streamingTestEventSuccess"),
                    description: t("streamingTestEventSuccessDescription")
                });
            } else {
                toast({
                    variant: "destructive",
                    title: t("streamingTestEventFailed"),
                    description: result.error || t("streamingUnexpectedError")
                });
            }
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("streamingTestEventFailed"),
                description: formatAxiosError(e, t("streamingUnexpectedError"))
            });
        } finally {
            setTesting(false);
        }
    }

    return { testing, sendTestEvent };
}
