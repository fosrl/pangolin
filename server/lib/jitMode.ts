import { build } from "@server/build";

/**
 * Whether a client should be in JIT mode, where the connect and sync messages
 * carry no site peers and each site is connected on demand.
 *
 * SaaS switches a client into JIT mode once it has more sites than the org's
 * `settingsJitModeLimit`. A client can opt out by sending `disableJit` in its
 * register message (stored on `olms.jitModeDisabled`), for batch work that
 * needs every site connected up front.
 */
export function shouldUseJitMode(
    sitesCount: number,
    org: { settingsJitModeLimit: number },
    jitModeDisabled: boolean
): boolean {
    if (jitModeDisabled) {
        return false;
    }
    return build == "saas" && sitesCount > org.settingsJitModeLimit;
}
