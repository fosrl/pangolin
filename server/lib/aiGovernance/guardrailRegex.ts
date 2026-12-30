import { RE2JS } from "re2js";
import type { AiRegexFlags } from "@app/lib/aiAppCatalog";

// RE2 matches in time linear in the text, but multiplied by the size of the
// compiled pattern, which a counted repetition can make very large.
const MAX_PROGRAM_SIZE = 5000;

/**
 * Compiles a guardrail pattern the way olm does: RE2 syntax, with the flags
 * as an inline group.
 */
export function compileGuardrailRegex(
    pattern: string,
    flags: AiRegexFlags
): { regex: RE2JS } | { error: string } {
    try {
        const regex = RE2JS.compile(flags ? `(?${flags})${pattern}` : pattern);
        if (regex.programSize() > MAX_PROGRAM_SIZE) {
            return { error: "Pattern is too complex" };
        }
        return { regex };
    } catch {
        return { error: "Invalid regular expression (RE2 syntax)" };
    }
}
