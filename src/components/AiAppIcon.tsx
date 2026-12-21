import { cn } from "@app/lib/cn";

// Logos for the AI apps we have artwork for, by vendor. Each file is named
// for its own color, so the light-colored "-light" asset is the one shown in
// dark mode. Apps without a logo get their initial.
const LOGOS: Record<string, { light: string; dark: string }> = {
    claude: {
        light: "/third-party/claude-dark.svg",
        dark: "/third-party/claude-light.svg"
    },
    openai: {
        light: "/third-party/openai-dark.svg",
        dark: "/third-party/openai-light.svg"
    },
    opencode: {
        light: "/third-party/opencode-dark.svg",
        dark: "/third-party/opencode-light.svg"
    },
    gemini: {
        light: "/third-party/gemini-dark.svg",
        dark: "/third-party/gemini-light.svg"
    },
    antigravity: {
        light: "/third-party/antigravity-dark.png",
        dark: "/third-party/antigravity-light.png"
    }
};

const APP_LOGOS: Record<string, keyof typeof LOGOS> = {
    "claude-code": "claude",
    "claude-desktop": "claude",
    "claude-web": "claude",
    "codex-cli": "openai",
    "codex-desktop": "openai",
    "chatgpt-desktop": "openai",
    "chatgpt-web": "openai",
    opencode: "opencode",
    "gemini-web": "gemini",
    "google-ai-studio": "gemini",
    "antigravity-cli": "antigravity",
    "antigravity-desktop": "antigravity"
};

type AiAppIconProps = {
    appId: string;
    name: string;
    className?: string;
};

export function AiAppIcon({ appId, name, className }: AiAppIconProps) {
    const logo = LOGOS[APP_LOGOS[appId]];
    const box = cn(
        "flex size-6 shrink-0 items-center justify-center rounded-md border bg-background",
        className
    );
    if (!logo) {
        return (
            <span
                className={cn(
                    box,
                    "text-xs font-semibold text-muted-foreground"
                )}
            >
                {name.charAt(0).toUpperCase()}
            </span>
        );
    }
    return (
        <span className={box}>
            <img
                src={logo.light}
                alt=""
                aria-hidden
                className="size-4 object-contain dark:hidden"
            />
            <img
                src={logo.dark}
                alt=""
                aria-hidden
                className="hidden size-4 object-contain dark:block"
            />
        </span>
    );
}
