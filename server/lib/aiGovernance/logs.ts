// The AI governance log is an enterprise feature. This is the OSS version of
// server/private/lib/aiGovernance/logs.ts.

/** Retention of the org's AI governance log; 0 means devices don't report. */
export async function getAiGovernanceLogRetentionDays(
    orgId: string
): Promise<number> {
    return 0;
}

export async function cleanUpOldAiGovernanceLogs(
    orgId: string,
    retentionDays: number
): Promise<void> {
    return;
}

export async function flushAiGovernanceLogToDb(): Promise<void> {
    return;
}
