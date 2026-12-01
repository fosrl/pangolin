import { redirect } from "next/navigation";

// IdPs are created from a dialog on the list page (`?create=1` opens it)
export default async function Page(props: {
    params: Promise<{ orgId: string }>;
}) {
    const { orgId } = await props.params;
    redirect(`/${orgId}/settings/idp?create=1`);
}
