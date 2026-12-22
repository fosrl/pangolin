import { redirect } from "next/navigation";

type PageProps = {
    params: Promise<{ orgId: string }>;
};

// AI app lists are now set per app on each role's AI tab, and the AI
// governance page shows what every scope has. Kept so old links still work.
export default async function Page(props: PageProps) {
    const { orgId } = await props.params;
    redirect(`/${orgId}/settings/ai-governance`);
}
