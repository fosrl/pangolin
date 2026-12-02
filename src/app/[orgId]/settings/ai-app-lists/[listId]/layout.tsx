import type { Metadata } from "next";

export const metadata: Metadata = {
    title: "AI App List"
};

export default function AiAppListLayout({
    children
}: {
    children: React.ReactNode;
}) {
    return children;
}
