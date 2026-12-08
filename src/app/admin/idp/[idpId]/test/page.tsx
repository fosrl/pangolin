import IdpTestPanel from "@app/components/idp/IdpTestPanel";
import { loadIdpTestPageData } from "@app/lib/idpTestPageData";

export default async function IdpTestPage(props: {
    params: Promise<{ idpId: string }>;
}) {
    const { idpId } = await props.params;
    // the layout already loaded the IdP (and redirects when it can't)
    const initialData = await loadIdpTestPageData(`/idp/${idpId}`);

    return <IdpTestPanel initialData={initialData} idpId={Number(idpId)} />;
}
