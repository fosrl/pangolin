import { RE2JS } from "re2js";

// For regular expressions that tenants write and anonymous requests run
// against. JavaScript's RegExp backtracks, so a pattern like `^/(a+)+$` can
// block the event loop for hours. RE2 matches in linear time and is the
// syntax Traefik uses for PathRegexp.
//
// Linear still means pattern size times input length, so both are capped.
const MAX_PATTERN_LENGTH = 1024;
const MAX_PROGRAM_SIZE = 1000;
export const MAX_REGEX_INPUT_LENGTH = 4096;

const MAX_CACHED_PATTERNS = 1000;
const cache = new Map<string, RE2JS | null>();

/** The compiled pattern, or null if it is invalid or too large to run. */
function compileSafeRegex(pattern: string): RE2JS | null {
    if (pattern.length > MAX_PATTERN_LENGTH) {
        return null;
    }

    let regex = cache.get(pattern);
    if (regex === undefined) {
        try {
            const compiled = RE2JS.compile(pattern);
            regex =
                compiled.programSize() <= MAX_PROGRAM_SIZE ? compiled : null;
        } catch {
            regex = null;
        }
        if (cache.size >= MAX_CACHED_PATTERNS) {
            cache.clear();
        }
        cache.set(pattern, regex);
    }
    return regex;
}

export function isSafeRegex(pattern: string): boolean {
    return compileSafeRegex(pattern) !== null;
}

export function safeRegexTest(pattern: string, input: string): boolean {
    if (input.length > MAX_REGEX_INPUT_LENGTH) {
        return false;
    }
    return compileSafeRegex(pattern)?.matcher(input).find() ?? false;
}

/**
 * `input.replace(new RegExp(pattern), replacement)` on the safe engine.
 * Returns the input unchanged if the pattern does not match or cannot run.
 */
export function safeRegexReplace(
    input: string,
    pattern: string,
    replacement: string
): string {
    const regex = compileSafeRegex(pattern);
    if (!regex || input.length > MAX_REGEX_INPUT_LENGTH) {
        return input;
    }
    const matcher = regex.matcher(input);
    if (!matcher.find()) {
        return input;
    }

    const match = Array.from(
        { length: matcher.groupCount() + 1 },
        (_, i) => matcher.group(i) ?? undefined
    );
    const names = Object.entries(regex.namedGroups());
    const result = Object.assign(match, {
        index: matcher.start(),
        groups: names.length
            ? Object.fromEntries(names.map(([name, i]) => [name, match[i]]))
            : undefined
    });

    // Hand the match to the built-in replace so `$1`, `$&`, `$<name>` and the
    // rest of the replacement syntax behave exactly as they did with RegExp.
    const nativeReplace = RegExp.prototype[Symbol.replace] as (
        this: object,
        input: string,
        replacement: string
    ) => string;
    return nativeReplace.call(
        { flags: "", exec: () => result },
        input,
        replacement
    );
}
