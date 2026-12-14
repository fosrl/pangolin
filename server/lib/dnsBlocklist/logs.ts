// The DNS query log is an enterprise feature. This is the OSS version of
// server/private/lib/dnsBlocklist/logs.ts.

export async function cleanUpOldDnsQueryLogs(
    orgId: string,
    retentionDays: number
): Promise<void> {
    return;
}

export async function flushDnsQueryLogToDb(): Promise<void> {
    return;
}
