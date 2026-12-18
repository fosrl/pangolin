"use client";

import { cn } from "@app/lib/cn";
import Image from "next/image";
import { ReactNode } from "react";

type Props = {
    type?: string | null;
    variant?: string | null;
    size?: number;
    className?: string;
    alt?: string;
    fallback?: ReactNode;
};

export default function IdpTypeIcon({
    type,
    variant,
    size = 16,
    className,
    alt,
    fallback = null
}: Props) {
    const effectiveType = (variant || type || "").toLowerCase();

    console.log(`[IdpTypeIcon]`, { effectiveType, variant, type });

    let src: string | null = null;
    let defaultAlt = "";

    switch (effectiveType) {
        case "google":
            src = "/idp/google.png";
            defaultAlt = "Google";
            break;
        case "azure":
            src = "/idp/azure.png";
            defaultAlt = "Azure";
            break;
        case "okta":
            src = "/idp/okta.png";
            defaultAlt = "Okta";
            break;
        case "jumpcloud":
            src = "/idp/jumpcloud.jpeg";
            defaultAlt = "Jumpcloud";
            break;
        case "oidc":
            src = "/idp/openid.png";
            defaultAlt = "OAuth2/OIDC";
            break;
    }

    if (!src) {
        return <>{fallback}</>;
    }

    return (
        <Image
            src={src}
            alt={alt ?? defaultAlt}
            width={size}
            height={size}
            className={cn("shrink-0 rounded", className)}
        />
    );
}
