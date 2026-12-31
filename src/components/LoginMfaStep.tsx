"use client";

import { useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import MfaChallengeForm from "@app/components/MfaChallengeForm";
import { loginMfaProxy } from "@app/actions/server";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { cleanRedirect } from "@app/lib/cleanRedirect";
import { isDashboardHost } from "@app/lib/dashboardHost";
import type { MfaInput, MfaRequiredResponse } from "@server/auth/mfa";

type LoginMfaStepProps = {
    challenge: MfaRequiredResponse;
    redirect?: string;
    /** What to do once logged in. Goes to `redirect` by default. */
    onLogin?: (redirectUrl?: string) => void | Promise<void>;
    onBack: () => void;
    username?: string;
    autoStartSecurityKey?: boolean;
};

/** The second factor of a login. */
export default function LoginMfaStep({
    challenge,
    redirect,
    onLogin,
    onBack,
    username,
    autoStartSecurityKey
}: LoginMfaStepProps) {
    const t = useTranslations();
    const router = useRouter();
    const { env } = useEnvContext();
    const { resourceGuid } = useParams();
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);

    async function submit(input: MfaInput) {
        setError(null);
        setLoading(true);
        try {
            const res = await loginMfaProxy({
                ...input,
                resourceGuid: resourceGuid as string | undefined
            });
            if (res.error) {
                setError(res.message);
                return;
            }

            if (res.data?.emailVerificationRequired) {
                if (!isDashboardHost(env.app.dashboardUrl)) {
                    setError(
                        t("emailVerificationRequired", {
                            dashboardUrl: env.app.dashboardUrl
                        })
                    );
                    return;
                }
                router.push(
                    redirect
                        ? `/auth/verify-email?redirect=${encodeURIComponent(redirect)}`
                        : "/auth/verify-email"
                );
                return;
            }

            if (onLogin) {
                await onLogin(redirect);
            } else {
                router.replace(redirect ? cleanRedirect(redirect) : "/");
            }
        } catch (e) {
            console.error(e);
            setError(t("loginError"));
        } finally {
            setLoading(false);
        }
    }

    return (
        <MfaChallengeForm
            // a new challenge starts over
            key={challenge.mfaToken}
            challenge={challenge}
            onSubmit={submit}
            onBack={onBack}
            backText={t("otpAuthBack")}
            error={error}
            loading={loading}
            username={username}
            autoStartSecurityKey={autoStartSecurityKey}
        />
    );
}
