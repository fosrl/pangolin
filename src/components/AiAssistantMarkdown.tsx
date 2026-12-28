"use client";

import { memo, useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { useTranslations } from "next-intl";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import Link from "next/link";
import { inDashboardPath } from "@app/lib/aiAssistantNavigation";
import { ANSWER_DISALLOWED_ELEMENTS } from "@app/lib/aiAssistantMarkdown";
import { useEnvContext } from "@app/hooks/useEnvContext";

// Matches `.ask-ai-prose` on the docs site. The dashboard has no typography
// plugin, so each element is styled here. Raw HTML in answers is not
// rendered, and neither are images (ANSWER_DISALLOWED_ELEMENTS).
const components: Components = {
    p: ({ children }) => (
        <p className="my-3 first:mt-0 last:mb-0">{children}</p>
    ),
    a: ({ children, href }) => <AnswerLink href={href}>{children}</AnswerLink>,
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
    pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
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

const linkClass =
    "font-medium text-primary no-underline underline-offset-2 hover:underline";

/** dashboard links open in place; docs and other sites in a new tab */
function AnswerLink({
    href,
    children
}: {
    href?: string;
    children?: React.ReactNode;
}) {
    // the page's own host, and the configured app.dashboard_url that tool
    // links use (they differ behind a proxy or in development)
    const { env } = useEnvContext();
    const dashboardUrl = env.app.dashboardUrl ?? "";
    const path =
        href && typeof window !== "undefined"
            ? inDashboardPath(href, [window.location.origin, dashboardUrl])
            : null;
    if (path) {
        return (
            <Link href={path} className={linkClass}>
                {children}
            </Link>
        );
    }
    return (
        <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={linkClass}
        >
            {children}
        </a>
    );
}

/** a code block with a copy button in its corner */
function CodeBlock({ children }: { children?: React.ReactNode }) {
    const t = useTranslations();
    const preRef = useRef<HTMLPreElement>(null);
    const [copied, setCopied] = useState(false);
    useEffect(() => {
        if (!copied) return;
        const timer = window.setTimeout(() => setCopied(false), 1500);
        return () => window.clearTimeout(timer);
    }, [copied]);

    const copy = async () => {
        const text = (preRef.current?.textContent ?? "").replace(/\n$/, "");
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
        } catch {
            // clipboard blocked (insecure origin): the text can still be selected
        }
    };

    return (
        <div className="group/code relative my-3 first:mt-0 last:mb-0">
            <pre
                ref={preRef}
                className="overflow-x-auto rounded-lg border bg-muted p-3 pr-10 text-[0.8125rem] leading-5 [&>code]:border-0 [&>code]:bg-transparent [&>code]:p-0 [&>code]:font-normal"
            >
                {children}
            </pre>
            <button
                type="button"
                className="absolute top-1.5 right-1.5 inline-flex size-7 cursor-pointer items-center justify-center rounded-md border bg-background text-muted-foreground shadow-xs transition-colors hover:bg-accent hover:text-foreground"
                aria-label={copied ? t("askAiCopied") : t("copy")}
                title={copied ? t("askAiCopied") : t("copy")}
                onClick={() => void copy()}
            >
                {copied ? (
                    <Check className="size-3.5" />
                ) : (
                    <Copy className="size-3.5" />
                )}
            </button>
        </div>
    );
}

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
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={components}
                disallowedElements={[...ANSWER_DISALLOWED_ELEMENTS]}
            >
                {text}
            </ReactMarkdown>
        </div>
    );
});
