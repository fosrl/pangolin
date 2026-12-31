"use client";

import { useEffect, useRef } from "react";
import { mfaChallengeProxy } from "@app/actions/server";
import { dashboardCopyOfPage } from "@app/lib/dashboardHost";
import type { MfaRequiredResponse } from "@server/auth/mfa";

const HASH_PARAM = "mfa";

/**
 * Continues a login on the dashboard's copy of the current page. Security
 * keys are bound to the dashboard's hostname, so a login started on an org's
 * own login domain has to move there to use one. The token goes in the
 * fragment, which browsers don't send to servers or in the Referer header.
 */
export function handOffMfaToDashboard(dashboardUrl: string, mfaToken: string) {
    const target = dashboardCopyOfPage(dashboardUrl);
    target.hash = new URLSearchParams({ [HASH_PARAM]: mfaToken }).toString();
    window.location.href = target.toString();
}

/** Picks up a login handed over by `handOffMfaToDashboard`. */
export function useMfaHandoff(
    onChallenge: (challenge: MfaRequiredResponse) => void,
    onError: (message: string) => void
) {
    const handled = useRef(false);

    useEffect(() => {
        if (handled.current) {
            return;
        }
        const mfaToken = new URLSearchParams(
            window.location.hash.replace(/^#/, "")
        ).get(HASH_PARAM);
        if (!mfaToken) {
            return;
        }
        handled.current = true;
        // Next only learns about URL changes once its router has mounted, which
        // is after this effect, and only without its own state passed in.
        // Otherwise it puts the token back on the next navigation.
        setTimeout(() => {
            window.history.replaceState(
                null,
                "",
                `${window.location.pathname}${window.location.search}`
            );
        }, 0);
        void mfaChallengeProxy(mfaToken).then((res) => {
            if (res.error || !res.data) {
                onError(res.message);
                return;
            }
            onChallenge({
                codeRequested: true,
                mfaToken,
                mfaMethods: res.data.mfaMethods
            });
        });
    }, []);
}
