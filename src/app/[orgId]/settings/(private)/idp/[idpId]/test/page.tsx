import IdpTestPanel from "@app/components/idp/IdpTestPanel";
import { loadIdpTestPageData } from "@app/lib/idpTestPageData";

export default async function OrgIdpTestPage(props: {
    params: Promise<{ orgId: string; idpId: string }>;
}) {
    const { orgId, idpId } = await props.params;
    // the layout already loaded the IdP (and redirects when it can't)
    const initialData = await loadIdpTestPageData(
        `/org/${orgId}/idp/${idpId}`
    );

    return (
        <IdpTestPanel
            initialData={initialData}
            idpId={Number(idpId)}
            orgId={orgId}
        />
    );
}
