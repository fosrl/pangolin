import type { useTranslations } from "next-intl";

/** What to tell the user when the browser's security key prompt fails. */
export function getSecurityKeyErrorMessage(
    error: any,
    t: ReturnType<typeof useTranslations>
): string {
    if (error?.name === "NotAllowedError") {
        return error.message?.includes("denied permission")
            ? t("securityKeyPermissionDenied")
            : t("securityKeyRemovedTooQuickly");
    }
    if (error?.name === "NotSupportedError") {
        return t("securityKeyNotSupported");
    }
    return t("securityKeyUnknownError");
}
