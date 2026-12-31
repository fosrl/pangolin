export function getFirstString(value: unknown): string | undefined {
    if (typeof value === "string") {
        return value;
    }

    if (Array.isArray(value) && typeof value[0] === "string") {
        return value[0];
    }

    return undefined;
}

// Reads a numeric object ID sent by a client. Access checks and handlers parse
// the same value separately, so only accept the one spelling every parser reads
// the same way. `1e2`, `1.0`, `.1e3`, `0x1` and `01` all give NaN.
export function parseId(value: unknown): number {
    let id = NaN;
    if (typeof value === "number") {
        id = value;
    } else if (typeof value === "string" && /^[1-9]\d*$/.test(value)) {
        id = Number(value);
    }
    return Number.isSafeInteger(id) && id > 0 ? id : NaN;
}

type RoleIdSource = Record<string, unknown> | undefined;

// Every role ID a request names: `roleId` in the path, body or query, plus the
// body's `roleIds`. A handler may read any of them, so an access check has to
// cover them all: one it leaves out is one a caller can hide behind another.
// Null when an ID is invalid.
export function getRequestRoleIds(req: {
    params?: RoleIdSource;
    body?: RoleIdSource;
    query?: RoleIdSource;
}): number[] | null {
    const single = [
        req.params?.roleId,
        req.body?.roleId,
        req.query?.roleId
    ].filter(Boolean);
    const list = req.body?.roleIds || [];
    if (!Array.isArray(list)) {
        return null;
    }

    const ids = new Set([...single, ...list].map(parseId));
    return ids.has(NaN) ? null : [...ids];
}
