import { redirect } from "next/navigation";

// directory sync is part of Provisioning (and the API integration of Connection)
export default async function IdpPage(props: {
    params: Promise<{ orgId: string; idpId: string }>;
}) {
    const params = await props.params;
    redirect(`/${params.orgId}/settings/idp/${params.idpId}/provisioning`);
}
