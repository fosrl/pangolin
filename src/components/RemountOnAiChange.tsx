"use client";

import { Fragment, useEffect, useState } from "react";
import { AI_CHANGED_EVENT } from "@app/lib/aiAssistantPanel";

/**
 * Remounts the page content after the AI assistant changes something.
 * `router.refresh()` alone brings new server data, but forms (useForm
 * defaultValues) and providers (useState(serverValue)) keep what they copied
 * when they mounted, so the page would still show the old values.
 */
export function RemountOnAiChange({ children }: { children: React.ReactNode }) {
    const [key, setKey] = useState(0);

    useEffect(() => {
        const bump = () => setKey((k) => k + 1);
        window.addEventListener(AI_CHANGED_EVENT, bump);
        return () => window.removeEventListener(AI_CHANGED_EVENT, bump);
    }, []);

    return <Fragment key={key}>{children}</Fragment>;
}
