import { createHash, timingSafeEqual } from "node:crypto";
import config from "@server/lib/config";

// Gerbil's calls to the internal API carry no credentials: get-config trusts
// the public key in the request body. That is not enough to hand out
// WireGuard preshared keys, so a Gerbil that should get them has to present
// a secret shared with Pangolin (gerbil.shared_secret here, --shared-secret
// on Gerbil) in this header.
export const GERBIL_SECRET_HEADER = "x-gerbil-secret";

export type GerbilAuthResult =
    // the caller presented the configured secret
    | "authenticated"
    // no secret presented, or none configured here: served as before, but
    // never given preshared keys and never allowed to change capabilities
    | "unauthenticated"
    // a secret was presented and it is wrong
    | "rejected";

export function gerbilSharedSecret(): string | undefined {
    return config.getRawConfig().gerbil.shared_secret || undefined;
}

export function checkGerbilSecret(
    configured: string | undefined,
    presented: string | string[] | undefined
): GerbilAuthResult {
    if (Array.isArray(presented)) {
        return "rejected";
    }
    if (!presented) {
        return "unauthenticated";
    }
    if (!configured) {
        // A Gerbil that sends a secret expects to be authenticated. Refuse
        // it so the mismatch shows up instead of running without keys.
        return "rejected";
    }
    // Hash both so the comparison takes the same time whatever their lengths
    const a = createHash("sha256").update(configured).digest();
    const b = createHash("sha256").update(presented).digest();
    return timingSafeEqual(a, b) ? "authenticated" : "rejected";
}
