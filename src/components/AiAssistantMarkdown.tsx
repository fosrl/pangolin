"use client";

import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

// Matches `.ask-ai-prose` on the docs site. The dashboard has no typography
// plugin, so each element is styled here. Raw HTML in answers is not rendered.
const components: Components = {
    p: ({ children }) => (
        <p className="my-3 first:mt-0 last:mb-0">{children}</p>
    ),
    a: ({ children, href }) => (
        <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-primary no-underline underline-offset-2 hover:underline"
        >
            {children}
        </a>
    ),
    strong: ({ children }) => (
        <strong className="font-semibold text-foreground">{children}</strong>
    ),
    ul: ({ children }) => (
        <ul className="my-3 list-disc space-y-1 pl-5 marker:text-muted-foreground first:mt-0 last:mb-0">
            {children}
        </ul>
    ),
    ol: ({ children }) => (
        <ol className="my-3 list-decimal space-y-1 pl-5 marker:text-muted-foreground first:mt-0 last:mb-0">
            {children}
        </ol>
    ),
    h1: ({ children }) => <Heading>{children}</Heading>,
    h2: ({ children }) => <Heading>{children}</Heading>,
    h3: ({ children }) => <Heading>{children}</Heading>,
    h4: ({ children }) => <Heading>{children}</Heading>,
    blockquote: ({ children }) => (
        <blockquote className="my-3 border-l-2 pl-3 text-muted-foreground">
            {children}
        </blockquote>
    ),
    pre: ({ children }) => (
        <pre className="my-3 overflow-x-auto rounded-lg border bg-muted p-3 text-[0.8125rem] leading-5 first:mt-0 last:mb-0 [&>code]:border-0 [&>code]:bg-transparent [&>code]:p-0 [&>code]:font-normal">
            {children}
        </pre>
    ),
    code: ({ children }) => (
        <code className="rounded-[0.3rem] border bg-muted px-[0.3em] py-[0.1em] font-mono text-[0.85em] font-medium">
            {children}
        </code>
    ),
    table: ({ children }) => (
        <div className="my-3 overflow-x-auto">
            <table className="w-full border-collapse text-xs">{children}</table>
        </div>
    ),
    th: ({ children }) => (
        <th className="border-b px-2 py-1.5 text-left font-semibold">
            {children}
        </th>
    ),
    td: ({ children }) => <td className="border-b px-2 py-1.5">{children}</td>,
    hr: () => <hr className="my-4" />
};

function Heading({ children }: { children?: React.ReactNode }) {
    return (
        <p className="mt-5 mb-2 font-bold first:mt-0 text-foreground">
            {children}
        </p>
    );
}

export const AiAssistantMarkdown = memo(function AiAssistantMarkdown({
    text
}: {
    text: string;
}) {
    return (
        <div className="text-sm leading-[1.6] text-foreground">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
                {text}
            </ReactMarkdown>
        </div>
    );
});
