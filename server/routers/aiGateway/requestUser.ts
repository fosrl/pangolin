import config from "@server/lib/config";

export type RequestUser = {
    userId: string;
    username: string;
    email: string | null;
    name: string | null;
    role: string | null;
    roleIds: number[];
};

// Identity headers forwarded to the upstream inference endpoint when the
// requesting user is known. Omitted entirely (not sent empty) when we
// couldn't resolve a user for the request.
export function applyRequestUserHeaders(
    headers: Record<string, string>,
    requestUser: RequestUser | null
): void {
    if (!requestUser) {
        return;
    }
    const remoteHeaders = config.getRawConfig().server.remote_headers;
    headers[remoteHeaders.user] = requestUser.username;
    if (requestUser.email) {
        headers[remoteHeaders.email] = requestUser.email;
    }
    if (requestUser.name) {
        headers[remoteHeaders.name] = requestUser.name;
    }
    if (requestUser.role) {
        headers[remoteHeaders.role] = requestUser.role;
    }
}
