import type { Metadata } from "next";

export const metadata: Metadata = {
    title: "Create AI App List"
};

export default function CreateAiAppListLayout({
    children
}: {
    children: React.ReactNode;
}) {
    return children;
}
