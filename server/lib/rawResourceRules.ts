// Which targets Newt may listen for. A disabled raw (TCP/UDP) resource has
// none. Kept free of messaging so configuration builders can import it.
import { resources, targets } from "@server/db";
import { eq, isNull, notInArray, or } from "drizzle-orm";

const RAW_MODES: ("tcp" | "udp")[] = ["tcp", "udp"];

type ResourceState = { mode: string | null; enabled: boolean };

export const isRawMode = (mode: string | null): mode is "tcp" | "udp" =>
    RAW_MODES.includes(mode as "tcp" | "udp");

/** The targets Newt may listen for: none while a raw resource is disabled. */
export function listenableTargets<T>(
    resource: ResourceState | undefined,
    candidates: T[]
): T[] {
    return resource && isRawMode(resource.mode) && !resource.enabled
        ? []
        : candidates;
}

/** The same rule for queries that join targets to their resource. */
export const hasListenableResource = () =>
    or(
        isNull(targets.resourceId),
        eq(resources.enabled, true),
        notInArray(resources.mode, RAW_MODES)
    );
