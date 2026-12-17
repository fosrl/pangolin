/**
 * Replaces the model id in a path-model request path (`/model/{id}/...`,
 * `/models/{id}:generateContent`) when the model has an upstream alias.
 */
export function rewritePathModel(
    path: string,
    from: string,
    to: string
): string {
    if (from === to) return path;
    const [pathname, query] = [
        path.split("?")[0],
        path.includes("?") ? path.slice(path.indexOf("?")) : ""
    ];
    const encodedFrom = encodeURIComponent(from);
    const segments = pathname.split("/");
    for (let i = 0; i < segments.length; i++) {
        const segment = segments[i];
        for (const candidate of [from, encodedFrom]) {
            if (segment === candidate) {
                segments[i] = encodeURIComponent(to);
                return segments.join("/") + query;
            }
            if (segment.startsWith(`${candidate}:`)) {
                segments[i] =
                    encodeURIComponent(to) + segment.slice(candidate.length);
                return segments.join("/") + query;
            }
        }
    }
    return path;
}
