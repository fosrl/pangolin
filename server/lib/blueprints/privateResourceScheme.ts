type Scheme = "http" | "https";

/**
 * The scheme to store for a private resource from a blueprint. Newt is sent no
 * target for an http resource without a scheme, so one always gets a value:
 * what the blueprint says, else what is already stored, else the dashboard's
 * default.
 */
export function resolvePrivateResourceScheme(
    mode: string,
    scheme: Scheme | null | undefined,
    existingScheme: Scheme | null | undefined
): Scheme | null | undefined {
    if (mode !== "http") {
        return scheme;
    }
    return scheme ?? existingScheme ?? "http";
}
