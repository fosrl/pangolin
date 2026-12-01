import { redirect } from "next/navigation";

// the mappings and policies are part of Provisioning
export default async function IdpPage(props: {
    params: Promise<{ idpId: string }>;
}) {
    const params = await props.params;
    redirect(`/admin/idp/${params.idpId}/provisioning`);
}
