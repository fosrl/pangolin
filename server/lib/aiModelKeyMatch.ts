import { matchSegmentGlob } from "@server/lib/pathMatch";

// The requested model comes from the request body, so bound the matching work.
// Longer names match nothing, which the allowlist treats as not permitted.
export const MAX_MODEL_NAME_LENGTH = 2048;

export function isModelKeyPattern(key: string): boolean {
    return key.includes("*") || key.includes("?");
}

export function modelKeyMatches(
    pattern: string,
    requestedModel: string
): boolean {
    if (requestedModel.length > MAX_MODEL_NAME_LENGTH) {
        return false;
    }
    // not a regex: `*a*a*a*b` compiled to `.*` groups backtracks badly
    return matchSegmentGlob(pattern, requestedModel);
}

function wildcardCharCount(key: string): number {
    let count = 0;
    for (const char of key) {
        if (char === "*" || char === "?") {
            count += 1;
        }
    }
    return count;
}

function literalLength(key: string): number {
    return key.replace(/[*?]/g, "").length;
}

/**
 * Sort comparator: more specific patterns sort before less specific ones
 * (negative when `a` is more specific than `b`).
 *
 * 1. Exact keys beat patterns
 * 2. Fewer wildcard characters win
 * 3. Longer literal length wins
 */
export function compareModelKeySpecificity(a: string, b: string): number {
    const aIsPattern = isModelKeyPattern(a);
    const bIsPattern = isModelKeyPattern(b);

    if (aIsPattern !== bIsPattern) {
        return aIsPattern ? 1 : -1;
    }

    const wildcardDiff = wildcardCharCount(a) - wildcardCharCount(b);
    if (wildcardDiff !== 0) {
        return wildcardDiff;
    }

    return literalLength(b) - literalLength(a);
}

/**
 * Provider-layer policy: empty allowlist denies all. Blocklist only applies
 * after an allow match.
 */
export function isAllowedByLists(
    requested: string,
    allows: string[],
    blocks: string[]
): boolean {
    if (allows.length === 0) {
        return false;
    }
    if (!allows.some((pattern) => modelKeyMatches(pattern, requested))) {
        return false;
    }
    if (blocks.some((pattern) => modelKeyMatches(pattern, requested))) {
        return false;
    }
    return true;
}

/**
 * Among allow patterns that match `requested`, return the most specific one,
 * or null if none match.
 */
export function mostSpecificMatchingAllow(
    requested: string,
    allows: string[]
): string | null {
    const matching = allows.filter((pattern) =>
        modelKeyMatches(pattern, requested)
    );
    if (matching.length === 0) {
        return null;
    }
    matching.sort(compareModelKeySpecificity);
    return matching[0];
}
