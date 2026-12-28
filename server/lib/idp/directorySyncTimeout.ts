/**
 * How long a "Sync now" or sync preview request may take. Both read the whole
 * directory and plan every user, which can take minutes for a large directory
 * (thousands of users, or many groups on Google Workspace). Shared by the API
 * server's request timeout and the dashboard's API calls.
 */
export const DIRECTORY_SYNC_REQUEST_TIMEOUT_MS = 5 * 60 * 1000;

// POST /api/v1/idp/:idpId/sync and POST /api/v1/org/:orgId/idp/:idpId/sync
const DIRECTORY_SYNC_PATH = /^\/api\/v1\/(?:org\/[^/]+\/)?idp\/[^/]+\/sync\/?$/;

/** Whether the request is a dashboard "Sync now" or sync preview. */
export function isDirectorySyncRequest(req: {
    method: string;
    path: string;
}): boolean {
    return req.method === "POST" && DIRECTORY_SYNC_PATH.test(req.path);
}
