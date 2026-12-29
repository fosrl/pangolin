import { DevicePostureSettings } from "@app/components/DevicePostureSettings";
import { internal } from "@app/lib/api";
import { authCookieHeader } from "@app/lib/api/cookies";
import { pullEnv } from "@app/lib/pullEnv";
import type { DevicePosturePolicy } from "@server/lib/devicePostureChecks";
import type { ListUserDevicesResponse } from "@server/routers/client";
import { AxiosResponse } from "axios";
import { redirect } from "next/navigation";

type PageProps = {
    params: Promise<{ orgId: string }>;
};

export default async function DevicePosturePage(props: PageProps) {
    const { orgId } = await props.params;
    if (pullEnv().flags.disableEnterpriseFeatures) {
        redirect(`/${orgId}/settings/general`);
    }

    // The route doesn't exist in the Community Edition, where the page only
    // shows what the feature offers.
    const policy = await internal
        .get<AxiosResponse<DevicePosturePolicy>>(
            `/org/${orgId}/device-posture`,
            await authCookieHeader()
        )
        .then((res) => res.data.data)
        .catch(() => null);

    // the same list and filter the link opens, so the number matches it
    const failingDevices = policy?.enabled
        ? await internal
              .get<AxiosResponse<ListUserDevicesResponse>>(
                  `/org/${orgId}/user-devices?posture=failing&pageSize=1`,
                  await authCookieHeader()
              )
              .then((res) => res.data.data.pagination.total)
              .catch(() => 0)
        : 0;

    return (
        <DevicePostureSettings
            orgId={orgId}
            initialPolicy={policy}
            failingDevices={failingDevices}
        />
    );
}
