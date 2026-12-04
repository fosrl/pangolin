import type { Metadata } from "next";

export const metadata: Metadata = {
    title: "DNS List"
};

export default function DnsBlockListLayout({
    children
}: {
    children: React.ReactNode;
}) {
    return children;
}
