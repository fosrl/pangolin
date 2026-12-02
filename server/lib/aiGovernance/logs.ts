// The AI governance log is an enterprise feature. This is the OSS version of
// server/private/lib/aiGovernance/logs.ts.

export async function cleanUpOldAiGovernanceLogs(
    orgId: string,
    retentionDays: number
): Promise<void> {
    return;
}

export async function flushAiGovernanceLogToDb(): Promise<void> {
    return;
}
