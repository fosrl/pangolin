import { redirect } from "next/navigation";

type PageProps = {
    params: Promise<{ orgId: string; niceId: string }>;
};

// The tab moved to /guardrails. Kept so old links still work.
export default async function Page(props: PageProps) {
    const { orgId, niceId } = await props.params;
    redirect(`/${orgId}/settings/resources/private/${niceId}/guardrails`);
}
