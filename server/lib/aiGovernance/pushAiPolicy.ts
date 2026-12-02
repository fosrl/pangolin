import type { Olm } from "@server/db";

// AI app governance is an enterprise feature. This is the OSS version of
// server/private/lib/aiGovernance/pushAiPolicy.ts, which sends nothing.
export async function sendAiPolicy(
    olm: Olm,
    mode: "register" | "push"
): Promise<void> {}
