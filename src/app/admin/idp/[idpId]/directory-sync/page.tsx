import { redirect } from "next/navigation";

// directory sync is part of Provisioning (and the API integration of Connection)
export default async function IdpPage(props: {
    params: Promise<{ idpId: string }>;
}) {
    const params = await props.params;
    redirect(`/admin/idp/${params.idpId}/provisioning`);
}
