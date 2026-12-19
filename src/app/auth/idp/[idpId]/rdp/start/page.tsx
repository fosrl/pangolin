"use client";

import { Alert, AlertDescription } from "@app/components/ui/alert";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import {
    RDP_ENTRA_MESSAGE_TYPE,
    type RdpEntraMessage
} from "@app/lib/rdpEntraPopup";
import type { GenerateOidcUrlResponse } from "@server/routers/idp";
import { AxiosResponse } from "axios";
import { AlertCircle, Loader2 } from "lucide-react";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/**
 * Opened in a popup by the browser RDP client. Starts the Entra sign-in from
 * the dashboard's origin, so the OIDC state cookie is set where the callback
 * page reads it.
 */
export default function RdpEntraStartPage() {
    const { idpId } = useParams<{ idpId: string }>();
    const searchParams = useSearchParams();
    const { env } = useEnvContext();
    const api = createApiClient({ env });

    const [error, setError] = useState<string | null>(null);
    const started = useRef(false);

    useEffect(() => {
        if (started.current) return;
        started.current = true;

        const origin = searchParams.get("origin") ?? "";
        const orgId = searchParams.get("orgId");

        api.post<AxiosResponse<GenerateOidcUrlResponse>>(
            `/auth/idp/${idpId}/oidc/generate-url`,
            {
                redirectUrl: "/",
                rdp:
                    searchParams.get("purpose") === "devices"
                        ? { purpose: "devices", origin }
                        : {
                              purpose: "token",
                              deviceName: searchParams.get("deviceName") ?? "",
                              reqCnf: searchParams.get("reqCnf") ?? "",
                              origin
                          }
            },
            { params: orgId ? { orgId } : undefined }
        )
            .then((res) => {
                window.location.href = res.data.data.redirectUrl;
            })
            .catch((e) => {
                const message: RdpEntraMessage = {
                    type: RDP_ENTRA_MESSAGE_TYPE,
                    error: formatAxiosError(e)
                };
                setError(message.error!);
                if (origin) {
                    (window.opener as Window | null)?.postMessage(
                        message,
                        origin
                    );
                }
            });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return error ? (
        <Alert variant="destructive">
            <AlertCircle className="h-5 w-5" />
            <AlertDescription>{error}</AlertDescription>
        </Alert>
    ) : (
        <div className="flex justify-center">
            <Loader2 className="h-5 w-5 animate-spin" />
        </div>
    );
}
