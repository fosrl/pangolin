// The AI apps Pangolin can govern on a device. Shared by the dashboard and the
// server. The matchers are sent to olm with each policy, so a fingerprint that
// changes upstream can be fixed here without a client release.
//
// olm intercepts every host of a governed app and identifies each request by
// trying the apps that share that host in catalog order; the first app with a
// matching matcher wins. Apps that need a fingerprint to be told apart (a CLI
// and a browser on the same host) therefore come before the catch-all ones.

export type AiAppCategory = "desktop" | "agent" | "browser";

/**
 * One way to recognise an app's requests. Every field that is set must match.
 * Header and user-agent patterns are RE2 regular expressions, matched
 * case-insensitively.
 */
export type AiAppMatcher = {
    /**
     * Exact host names, "*.example.com" for any subdomain, or one "*"
     * elsewhere for part of a single label ("bedrock-runtime.*.amazonaws.com";
     * olm versions without support for it ignore those).
     */
    hosts: string[];
    /** Only requests whose path starts with one of these. */
    pathPrefixes?: string[];
    userAgent?: string;
    /** The request must not have a user agent matching this. */
    notUserAgent?: string;
    /** Header name (lower case) to pattern. */
    headers?: Record<string, string>;
};

/**
 * A provider API endpoint whose requests can be sent to a Pangolin AI gateway
 * (inference) resource instead of the provider. The gateway serves the same
 * API at gatewayPath with the org's own provider keys.
 *
 * path may have one "*", which matches part of a single path segment; in
 * gatewayPath it stands for what matched. olm versions without support for it
 * never match such a route, so the app stays guarded on the device.
 */
export type AiAppUpstreamRoute = {
    host: string;
    path: string;
    gatewayPath: string;
};

export type AiAppDefinition = {
    id: string;
    name: string;
    category: AiAppCategory;
    matchers: AiAppMatcher[];
    /**
     * The requests the guardrails run on: RE2 patterns matched
     * case-insensitively against the URL path. These are the endpoints that
     * carry prompts to a model. Everything else the app sends (page loads,
     * sign-in, settings, telemetry) is passed through uninspected, since a
     * rule like the PII template would otherwise break it.
     *
     * Empty for apps that can only be blocked: their model endpoints have not
     * been mapped yet, so a regulate list can't select them.
     */
    inspectPaths: string[];
    /** Set for apps whose provider API traffic can go through the gateway. */
    upstreamRoutes?: AiAppUpstreamRoute[];
};

const ANTHROPIC_API = "api.anthropic.com";
const OPENAI_API = "api.openai.com";
const GEMINI_API = "generativelanguage.googleapis.com";

const anthropicRoutes = (host: string): AiAppUpstreamRoute[] => [
    { host, path: "/v1/messages", gatewayPath: "/v1/messages" }
];

const openAiRoutes = (host: string, prefix = ""): AiAppUpstreamRoute[] => [
    {
        host,
        path: `${prefix}/v1/chat/completions`,
        gatewayPath: "/v1/chat/completions"
    },
    {
        host,
        path: `${prefix}/v1/responses`,
        gatewayPath: "/v1/responses"
    }
];

// Gemini has the model name in the path.
const geminiRoutes = (host: string): AiAppUpstreamRoute[] =>
    ["generateContent", "streamGenerateContent"].map((method) => ({
        host,
        path: `/v1beta/models/*:${method}`,
        gatewayPath: `/v1beta/models/*:${method}`
    }));

/** An OpenAI-compatible API whose base URL is https://<host><basePath>. */
const compatibleRoutes = (
    host: string,
    basePath: string
): AiAppUpstreamRoute[] =>
    ["/chat/completions", "/responses"].map((endpoint) => ({
        host,
        path: `${basePath}${endpoint}`,
        gatewayPath: `/v1${endpoint}`
    }));

// Providers OpenCode can use besides the ones it has routes of its own for.
// Hosts and base paths are from OpenCode's provider list (models.dev).
const OPENCODE_COMPATIBLE_APIS: readonly [host: string, basePath: string][] = [
    ["api.groq.com", "/openai/v1"],
    ["api.mistral.ai", "/v1"],
    ["api.x.ai", "/v1"],
    ["api.deepseek.com", ""],
    ["api.deepseek.com", "/v1"],
    ["api.moonshot.ai", "/v1"],
    ["api.moonshot.cn", "/v1"],
    ["api.kimi.com", "/coding/v1"],
    ["api.kimi.ai", "/coding/v1"],
    ["api.cerebras.ai", "/v1"],
    ["api.together.xyz", "/v1"],
    ["api.deepinfra.com", "/v1/openai"],
    ["api.fireworks.ai", "/inference/v1"],
    ["api.perplexity.ai", ""],
    ["api.perplexity.ai", "/v1"],
    ["integrate.api.nvidia.com", "/v1"],
    ["router.huggingface.co", "/v1"],
    ["dashscope-intl.aliyuncs.com", "/compatible-mode/v1"],
    ["dashscope.aliyuncs.com", "/compatible-mode/v1"],
    ["api.z.ai", "/api/paas/v4"],
    ["api.z.ai", "/api/coding/paas/v4"],
    ["open.bigmodel.cn", "/api/paas/v4"],
    ["open.bigmodel.cn", "/api/coding/paas/v4"]
];
// These serve the Anthropic Messages API.
const OPENCODE_ANTHROPIC_COMPATIBLE_HOSTS = [
    "api.minimax.io",
    "api.minimax.cn"
];
// Blocked and guarded, but not routed: the URL or body names something in the
// user's own cloud account (deployment, project), or the API isn't one the
// gateway serves (Vercel's).
const OPENCODE_DEVICE_ONLY_HOSTS = [
    "*.openai.azure.com",
    "*.cognitiveservices.azure.com",
    "*.services.ai.azure.com",
    "bedrock-runtime.*.amazonaws.com",
    "aiplatform.googleapis.com",
    "*-aiplatform.googleapis.com",
    "aiplatform.*.rep.googleapis.com",
    "ai-gateway.vercel.sh"
];

// Model endpoints, by provider.
const ANTHROPIC_MESSAGES = "^/v1/messages(/|$)";
const OPENAI_INFERENCE = "/(chat/completions|responses|completions)$";
const CODEX_BACKEND = "^/backend-api/codex/responses$";
const NESTED_ANTHROPIC_MESSAGES = "/v1/messages$";
const BEDROCK_INFERENCE =
    "^/model/.+/(converse|converse-stream|invoke|invoke-with-response-stream)$";
const VERTEX_RAW_PREDICT = ":(stream)?rawpredict$";
const VERCEL_INFERENCE = "/language-model$";
const GEMINI_GENERATE = ":(stream)?generatecontent$";
// claude.ai's chat API. Messages are sent with the ConversationService
// PerformAction RPC (Connect, JSON bodies); the older REST completion
// endpoints are kept for clients that still use them.
const CLAUDE_AI_CHAT = [
    "^/claudeai-rpc/anthropic\\.[a-z0-9_.]+\\.conversationservice/performaction$",
    "^/api/organizations/[^/]+/chat_conversations/[^/]+/[a-z_]*completion$"
];
// chatgpt.com's chat API: /backend-api when signed in, /backend-anon and
// the *-mweb web client otherwise. The *-mweb client sends the prompt as a
// form field of conversation/updates (and the draft context to prepare).
const CHATGPT_CHAT =
    "^/(backend-api|backend-anon|[a-z-]*mweb)/(f/)?conversation(/(prepare|updates))?$";

// The originators the Codex CLI sends, in its originator header and as the
// product in its user agent: codex-tui (the interactive TUI, as of 0.173),
// codex_cli_rs (older releases), codex_exec ("codex exec") and codex_sdk_ts
// (the TypeScript SDK, which runs codex exec).
const CODEX_CLI_ORIGINATORS = "codex-tui|codex_cli_rs|codex_exec|codex_sdk_ts";

// Electron and native desktop shells put their own product token in the user
// agent; a plain browser does not.
const DESKTOP_SHELL_UA = "electron/|\\bclaude/\\d|\\bchatgpt/\\d|codex";

/**
 * An app that can only be blocked, recognised by its hosts alone. Every
 * request to them is the app's, whatever sends it (browser, desktop or mobile
 * app), so no user agent check is needed.
 */
function blockOnlyApp(
    id: string,
    name: string,
    category: AiAppCategory,
    hosts: string[]
): AiAppDefinition {
    return { id, name, category, inspectPaths: [], matchers: [{ hosts }] };
}

export const AI_APP_CATALOG: readonly AiAppDefinition[] = [
    // Coding agents. They talk to provider APIs and are identified by the
    // user agent or headers they send.
    {
        id: "claude-code",
        name: "Claude Code",
        category: "agent",
        inspectPaths: [ANTHROPIC_MESSAGES],
        matchers: [
            { hosts: [ANTHROPIC_API], userAgent: "^claude-cli/" },
            { hosts: [ANTHROPIC_API], headers: { "x-app": "^cli$" } }
        ],
        upstreamRoutes: anthropicRoutes(ANTHROPIC_API)
    },
    {
        id: "codex-cli",
        name: "Codex CLI",
        category: "agent",
        inspectPaths: [OPENAI_INFERENCE, CODEX_BACKEND],
        matchers: [
            {
                hosts: [OPENAI_API, "chatgpt.com"],
                headers: { originator: `^(${CODEX_CLI_ORIGINATORS})$` }
            },
            {
                hosts: [OPENAI_API, "chatgpt.com"],
                userAgent: `^(${CODEX_CLI_ORIGINATORS})/`
            }
        ],
        // Only API-key traffic: ChatGPT sign-in uses chatgpt.com's own backend.
        upstreamRoutes: openAiRoutes(OPENAI_API)
    },
    {
        id: "opencode",
        name: "OpenCode",
        category: "agent",
        inspectPaths: [
            NESTED_ANTHROPIC_MESSAGES,
            OPENAI_INFERENCE,
            GEMINI_GENERATE,
            BEDROCK_INFERENCE,
            VERTEX_RAW_PREDICT,
            VERCEL_INFERENCE
        ],
        matchers: [
            {
                hosts: [
                    ANTHROPIC_API,
                    OPENAI_API,
                    "openrouter.ai",
                    "opencode.ai",
                    GEMINI_API,
                    ...new Set(OPENCODE_COMPATIBLE_APIS.map(([host]) => host)),
                    ...OPENCODE_ANTHROPIC_COMPATIBLE_HOSTS,
                    ...OPENCODE_DEVICE_ONLY_HOSTS
                ],
                userAgent: "opencode"
            },
            {
                hosts: ["openrouter.ai"],
                headers: { "x-title": "^opencode$" }
            }
        ],
        upstreamRoutes: [
            ...anthropicRoutes(ANTHROPIC_API),
            ...openAiRoutes(OPENAI_API),
            ...openAiRoutes("openrouter.ai", "/api"),
            ...geminiRoutes(GEMINI_API),
            ...OPENCODE_COMPATIBLE_APIS.flatMap(([host, basePath]) =>
                compatibleRoutes(host, basePath)
            ),
            ...OPENCODE_ANTHROPIC_COMPATIBLE_HOSTS.map((host) => ({
                host,
                path: "/anthropic/v1/messages",
                gatewayPath: "/v1/messages"
            }))
        ]
    },
    {
        id: "antigravity-cli",
        name: "Antigravity CLI",
        category: "agent",
        inspectPaths: [GEMINI_GENERATE],
        matchers: [
            {
                hosts: [
                    "cloudcode-pa.googleapis.com",
                    "daily-cloudcode-pa.googleapis.com"
                ],
                userAgent: "antigravity[-_ /]?cli\\b"
            }
        ]
    },

    // Desktop apps.
    {
        id: "codex-desktop",
        name: "Codex (desktop)",
        category: "desktop",
        inspectPaths: [OPENAI_INFERENCE, CODEX_BACKEND],
        matchers: [
            {
                hosts: [OPENAI_API, "chatgpt.com"],
                headers: { originator: "codex[ _-]?desktop" }
            },
            {
                hosts: [OPENAI_API, "chatgpt.com"],
                userAgent: "codex[ _-]?desktop|\\bcodex/\\d"
            }
        ]
    },
    {
        id: "antigravity-desktop",
        name: "Antigravity (desktop)",
        category: "desktop",
        inspectPaths: [GEMINI_GENERATE],
        matchers: [
            {
                hosts: [
                    "cloudcode-pa.googleapis.com",
                    "daily-cloudcode-pa.googleapis.com"
                ],
                // The desktop app sends "antigravity/<version>". Requiring the
                // digit keeps the CLI's "antigravity/cli/<version>" out, even
                // in a policy that leaves the CLI out.
                userAgent: "\\bantigravity/\\d"
            }
        ]
    },
    {
        id: "claude-desktop",
        name: "Claude Desktop",
        category: "desktop",
        inspectPaths: [...CLAUDE_AI_CHAT, ANTHROPIC_MESSAGES],
        matchers: [
            {
                hosts: ["claude.ai", "*.claude.ai", ANTHROPIC_API],
                userAgent: "\\bclaude/\\d"
            }
        ]
    },
    {
        id: "chatgpt-desktop",
        name: "ChatGPT (desktop)",
        category: "desktop",
        inspectPaths: [CHATGPT_CHAT],
        matchers: [
            {
                hosts: ["chatgpt.com", "*.chatgpt.com", "chat.openai.com"],
                userAgent: "\\bchatgpt/\\d"
            }
        ]
    },
    {
        // Formerly Cursor. The id stays "cursor" so saved lists keep it.
        id: "cursor",
        name: "Grok Build",
        category: "desktop",
        inspectPaths: [
            // Chat, agent and tab completion RPCs on api2.cursor.sh and friends.
            "^/(aiserver|agent)\\.v1\\.[a-z]+service/(stream|run)"
        ],
        // Grok Build's backend is only used by the editor.
        matchers: [{ hosts: ["cursor.sh", "*.cursor.sh"] }]
    },

    blockOnlyApp("github-copilot", "GitHub Copilot", "desktop", [
        "api.githubcopilot.com",
        "*.githubcopilot.com",
        "copilot-proxy.githubusercontent.com"
    ]),
    blockOnlyApp("windsurf", "Windsurf", "desktop", [
        "windsurf.com",
        "*.windsurf.com",
        "codeium.com",
        "*.codeium.com"
    ]),

    // Browsers. Last, because on the same hosts the desktop shells above are
    // told apart by their user agent.
    {
        id: "claude-web",
        name: "Claude web",
        category: "browser",
        inspectPaths: CLAUDE_AI_CHAT,
        matchers: [
            {
                hosts: ["claude.ai", "*.claude.ai"],
                userAgent: "^mozilla/",
                notUserAgent: DESKTOP_SHELL_UA
            }
        ]
    },
    {
        id: "chatgpt-web",
        name: "ChatGPT web",
        category: "browser",
        inspectPaths: [CHATGPT_CHAT],
        matchers: [
            {
                hosts: ["chatgpt.com", "*.chatgpt.com", "chat.openai.com"],
                userAgent: "^mozilla/",
                notUserAgent: DESKTOP_SHELL_UA
            }
        ]
    },

    // Chat sites that can only be blocked so far. Each has hosts of its own,
    // so their place in the catalog doesn't matter.
    blockOnlyApp("perplexity", "Perplexity", "browser", [
        "perplexity.ai",
        "*.perplexity.ai"
    ]),
    blockOnlyApp("gemini-web", "Gemini", "browser", [
        "gemini.google.com",
        "bard.google.com"
    ]),
    blockOnlyApp("google-ai-studio", "Google AI Studio", "browser", [
        "aistudio.google.com"
    ]),
    blockOnlyApp("notebooklm", "NotebookLM", "browser", [
        "notebooklm.google.com"
    ]),
    blockOnlyApp("microsoft-copilot", "Microsoft Copilot", "browser", [
        "copilot.microsoft.com",
        "copilot.cloud.microsoft",
        "sydney.bing.com"
    ]),
    blockOnlyApp("deepseek", "DeepSeek", "browser", [
        "deepseek.com",
        "*.deepseek.com"
    ]),
    blockOnlyApp("grok", "Grok", "browser", ["grok.com", "*.grok.com"]),
    blockOnlyApp("le-chat", "Le Chat (Mistral)", "browser", [
        "chat.mistral.ai"
    ]),
    blockOnlyApp("meta-ai", "Meta AI", "browser", ["meta.ai", "*.meta.ai"]),
    blockOnlyApp("poe", "Poe", "browser", ["poe.com", "*.poe.com"]),
    blockOnlyApp("character-ai", "Character.AI", "browser", [
        "character.ai",
        "*.character.ai"
    ])
];

export const AI_APP_IDS = AI_APP_CATALOG.map((app) => app.id);

export const AI_APP_CATEGORIES: readonly AiAppCategory[] = [
    "desktop",
    "agent",
    "browser"
];

export function getAiApp(id: string): AiAppDefinition | undefined {
    return AI_APP_CATALOG.find((app) => app.id === id);
}

export function isAiAppId(id: string): boolean {
    return AI_APP_CATALOG.some((app) => app.id === id);
}

/** Whether a regulate list can select the app (see inspectPaths). */
export function aiAppSupportsRegulation(id: string): boolean {
    return (getAiApp(id)?.inspectPaths.length ?? 0) > 0;
}

export function aiAppSupportsUpstream(id: string): boolean {
    return (getAiApp(id)?.upstreamRoutes?.length ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Guardrails
// ---------------------------------------------------------------------------

export const AI_GUARDRAIL_ACTIONS = ["block", "redact", "detect"] as const;
export type AiGuardrailAction = (typeof AI_GUARDRAIL_ACTIONS)[number];

export const AI_REDACTION_STRATEGIES = ["replace", "mask", "hash"] as const;
export type AiRedactionStrategy = (typeof AI_REDACTION_STRATEGIES)[number];

export const AI_REGEX_FLAGS = [
    "",
    "i",
    "m",
    "s",
    "im",
    "is",
    "ms",
    "ims"
] as const;
export type AiRegexFlags = (typeof AI_REGEX_FLAGS)[number];

export type AiRegexRule = {
    name: string;
    pattern: string;
    flags: AiRegexFlags;
    action: AiGuardrailAction;
    redactionStrategy: AiRedactionStrategy;
    /** Token used in redactions, e.g. EMAIL gives [EMAIL]. */
    entityType: string;
    /** Whole matches equal to one of these (case-insensitive) are ignored. */
    allowedValues: string[];
};

export const AI_PII_TYPES = [
    "EMAIL",
    "PHONE_NUMBER",
    "US_SSN",
    "CREDIT_CARD",
    "IP_ADDRESS"
] as const;

export type AiPiiType = (typeof AI_PII_TYPES)[number];

/** A built-in PII detector a list turns on, with what to do on a match. */
export type AiPiiDetector = {
    type: AiPiiType;
    action: AiGuardrailAction;
    /** Replaces the detector's pattern; unset uses AI_PII_DEFINITIONS. */
    pattern?: string;
    /** Whole matches (case-insensitive) that are let through. */
    allowedValues?: string[];
};

export type AiPiiDefinition = {
    type: AiPiiType;
    /** Rule name in the policy, the event log and block messages. */
    name: string;
    pattern: string;
    flags: AiRegexFlags;
    /**
     * Extra check olm runs on each match. "card" keeps only numbers that
     * start like a card network's and pass the Luhn checksum.
     */
    validate?: "card";
};

/**
 * The built-in PII detectors. Lists store only which are on and their action;
 * the patterns live here and are sent to olm as regex rules, so they can be
 * improved without a client release.
 */
export const AI_PII_DEFINITIONS: Record<AiPiiType, AiPiiDefinition> = {
    EMAIL: {
        type: "EMAIL",
        name: "Email address",
        flags: "i",
        pattern: "\\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}\\b"
    },
    PHONE_NUMBER: {
        type: "PHONE_NUMBER",
        name: "US phone number",
        flags: "",
        pattern:
            "\\b(?:\\+?1[-.\\s]?)?(?:\\(?\\d{3}\\)?[-.\\s]?)\\d{3}[-.\\s]?\\d{4}\\b"
    },
    US_SSN: {
        type: "US_SSN",
        name: "US Social Security Number",
        flags: "",
        pattern: "\\b\\d{3}-\\d{2}-\\d{4}\\b"
    },
    CREDIT_CARD: {
        type: "CREDIT_CARD",
        name: "Credit card number",
        flags: "",
        // Separators only between digits, so a redaction keeps the space
        // after the number.
        pattern: "\\b\\d(?:[ -]?\\d){12,18}\\b",
        validate: "card"
    },
    IP_ADDRESS: {
        type: "IP_ADDRESS",
        name: "IPv4 address",
        flags: "",
        pattern:
            "\\b(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)(?:\\.(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)){3}\\b"
    }
};

const ACTION_RANK: Record<AiGuardrailAction, number> = {
    detect: 0,
    redact: 1,
    block: 2
};

/** The stricter of two guardrail actions (block > redact > detect). */
export function strictestAction(
    a: AiGuardrailAction,
    b: AiGuardrailAction
): AiGuardrailAction {
    return ACTION_RANK[a] >= ACTION_RANK[b] ? a : b;
}

/**
 * Why a pattern can't be used, or null. olm compiles patterns with Go's RE2,
 * which has no lookaround or backreferences, so those are rejected here rather
 * than silently skipped on the device.
 */
export function aiRegexPatternError(pattern: string): string | null {
    if (pattern.length === 0) return "Pattern is empty";
    if (pattern.length > 1000) return "Pattern is too long";
    if (/\(\?<?[=!]/.test(pattern)) {
        return "Lookahead and lookbehind are not supported";
    }
    if (/\\[1-9]/.test(pattern) || /\\k</.test(pattern)) {
        return "Backreferences are not supported";
    }
    try {
        new RegExp(pattern);
    } catch {
        return "Invalid regular expression";
    }
    return null;
}
