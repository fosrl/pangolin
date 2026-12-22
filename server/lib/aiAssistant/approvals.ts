import type { AiAssistantApprovalMode } from "./configSchema";

/**
 * Whether the assistant's changes wait for the user's Approve/Deny. A user's
 * choice to allow all changes (sent by the browser) counts only where the
 * server leaves it to users.
 */
export function needsApproval(
    mode: AiAssistantApprovalMode,
    userAllowsAll: boolean
): boolean {
    if (mode === "always") return true;
    if (mode === "never") return false;
    return !userAllowsAll;
}
