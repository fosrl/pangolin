import type {
    PostureCheck,
    PostureStatus
} from "@server/lib/devicePostureChecks";

export type DevicePostureResult =
    | { allowed: true }
    | {
          allowed: false;
          /** sent to the client as is (olm/error or olm/terminate) */
          error: { code: string; message: string; checks: PostureCheck[] };
      };

/**
 * Whether a user device meets its org's posture requirements, from what the
 * device just reported. Always allowed in the Community Edition.
 */
export async function checkDevicePosture(_props: {
    orgId: string;
    fingerprint: unknown;
    postures: unknown;
}): Promise<DevicePostureResult> {
    return { allowed: true };
}

export type StoredDevicePosture = {
    status: Exclude<PostureStatus, "none">;
    checks: PostureCheck[];
};

/**
 * How the last report of an org's user devices compares to its requirements,
 * by client ID, or null when the org has none. All of its devices, or only
 * the given clients.
 */
export async function getStoredDevicePostures(
    _orgId: string,
    _clientIds?: number[]
): Promise<Map<number, StoredDevicePosture> | null> {
    return null;
}
