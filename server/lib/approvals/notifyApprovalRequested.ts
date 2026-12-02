// Approvals are an enterprise feature. This is the OSS version of
// server/private/lib/approvals/notifyApprovalRequested.ts, which sends nothing.

export type ApprovalRequest =
    | { type: "user_device"; orgId: string; userId: string; deviceName: string }
    | { type: "ai_app"; orgId: string; userId: string; aiAppId: string };

export function notifyApprovalRequested(request: ApprovalRequest): void {}
