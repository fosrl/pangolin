// Relaying email through the main server's integration API only exists on
// enterprise and saas builds. On OSS every email goes straight to SMTP.

export function isEmailRelayEnabled(): boolean {
    return false;
}

export async function relayResourceOtpEmail(
    _resourceId: number,
    _email: string
): Promise<void> {
    throw new Error("Email relay is not available in this build");
}
