import { redirect } from "next/navigation";

type PageProps = {
    params: Promise<{ orgId: string; roleId: string }>;
};

// The inference budget moved into the AI tab. Kept so old links still work.
export default async function Page(props: PageProps) {
    const { orgId, roleId } = await props.params;
    redirect(`/${orgId}/settings/access/roles/${roleId}/ai`);
}
