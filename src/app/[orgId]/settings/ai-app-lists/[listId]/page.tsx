import { redirect } from "next/navigation";

type Props = {
    params: Promise<{ orgId: string; listId: string }>;
};

export default async function AiAppListPage({ params }: Props) {
    const { orgId, listId } = await params;
    redirect(`/${orgId}/settings/ai-app-lists/${listId}/general`);
}
