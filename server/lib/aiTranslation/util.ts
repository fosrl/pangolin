import { createHash, randomBytes } from "crypto";
import type {
    IrBlock,
    IrCache,
    IrImageSource,
    IrTextBlock
} from "@server/lib/aiTranslation/ir";

// Gemini thought signatures ride inside tool call ids as
// `<base>__ts__<base64url(signature)>` (see protocols/gemini.ts).
export const THOUGHT_SIG_SEPARATOR = "__ts__";

/**
 * A tool call id for a provider that limits ids (OpenAI and Bedrock Converse
 * take at most 64 characters of [A-Za-z0-9_-]). Data only Gemini uses (the
 * thought signature) is dropped, and an id that is still too long is
 * replaced by a hash of it, so a call and its result keep matching ids.
 */
export function upstreamToolId(id: string): string {
    const at = id.indexOf(THOUGHT_SIG_SEPARATOR);
    const base = (at === -1 ? id : id.slice(0, at)).replace(
        /[^a-zA-Z0-9_-]/g,
        "_"
    );
    if (base && base.length <= 64) return base;
    return `call_${createHash("sha256").update(id).digest("hex").slice(0, 40)}`;
}

export function randomId(prefix: string, length = 24): string {
    return `${prefix}${randomBytes(Math.ceil(length / 2))
        .toString("hex")
        .slice(0, length)}`;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return value != null && typeof value === "object" && !Array.isArray(value);
}

export function asString(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value)
        ? value
        : undefined;
}

/** Parses tool-call arguments JSON; anything unparsable is kept under `_raw`. */
export function parseToolArguments(raw: unknown): Record<string, unknown> {
    if (isRecord(raw)) {
        return raw;
    }
    if (typeof raw !== "string" || raw.trim() === "") {
        return {};
    }
    try {
        const parsed = JSON.parse(raw);
        return isRecord(parsed) ? parsed : { value: parsed };
    } catch {
        return { _raw: raw };
    }
}

export function stringifyToolArguments(input: Record<string, unknown>): string {
    if (Object.keys(input).length === 1 && typeof input._raw === "string") {
        return input._raw;
    }
    return JSON.stringify(input ?? {});
}

/** `data:<mediaType>;base64,<data>` -> base64 source; anything else -> url. */
export function imageSourceFromUrl(url: string): IrImageSource {
    const match = /^data:([^;,]+)?(?:;[^,]*)?;base64,(.*)$/s.exec(url);
    if (match) {
        return {
            kind: "base64",
            mediaType: match[1] || "application/octet-stream",
            data: match[2]
        };
    }
    return { kind: "url", url };
}

export function imageSourceToUrl(source: IrImageSource): string {
    return source.kind === "base64"
        ? `data:${source.mediaType};base64,${source.data}`
        : source.url;
}

export function textOf(blocks: IrBlock[]): string {
    return blocks
        .filter((b): b is IrTextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");
}

export function textBlocks(text: string | undefined | null): IrTextBlock[] {
    return text ? [{ type: "text", text }] : [];
}

/** Adds `name` to `list` once. */
export function noteParam(list: string[], name: string): void {
    if (!list.includes(name)) {
        list.push(name);
    }
}

// Request fields every format treats as plumbing, never as "unsupported".
const ALWAYS_ACCEPTED = new Set(["model", "stream"]);

/** Records body keys not in `known` as ignored params. */
export function noteUnknownKeys(
    body: Record<string, unknown>,
    known: Set<string>,
    ignored: string[]
): void {
    for (const key of Object.keys(body)) {
        if (!known.has(key) && !ALWAYS_ACCEPTED.has(key)) {
            if (body[key] !== undefined && body[key] !== null) {
                noteParam(ignored, key);
            }
        }
    }
}

// Reasoning effort <-> thinking budget, for formats that only have one of
// the two. Budgets follow common provider defaults.
const EFFORT_BUDGETS = {
    minimal: 1024,
    low: 2048,
    medium: 8192,
    high: 24576,
    xhigh: 32768,
    max: 65536
} as const;

/** An effort level for formats whose scale stops at high. */
export function effortUpToHigh(
    effort: keyof typeof EFFORT_BUDGETS
): "minimal" | "low" | "medium" | "high" {
    return effort === "xhigh" || effort === "max" ? "high" : effort;
}

export function effortToBudget(
    effort: keyof typeof EFFORT_BUDGETS | undefined
): number {
    return EFFORT_BUDGETS[effort ?? "medium"];
}

export function budgetToEffort(
    budget: number | undefined
): keyof typeof EFFORT_BUDGETS {
    if (budget == null) return "medium";
    if (budget <= 1024) return "minimal";
    if (budget <= 4096) return "low";
    if (budget <= 16384) return "medium";
    if (budget <= 24576) return "high";
    if (budget <= 32768) return "xhigh";
    return "max";
}

export function nowSeconds(): number {
    return Math.floor(Date.now() / 1000);
}

/** Anthropic-style `cache_control` ({type: "ephemeral", ttl?}) as an IrCache. */
export function parseCacheControl(raw: unknown): IrCache | undefined {
    if (!isRecord(raw) || raw.type !== "ephemeral") return undefined;
    return raw.ttl === "1h" || raw.ttl === "5m" ? { ttl: raw.ttl } : {};
}

/**
 * An IrCache as Anthropic `cache_control`. `allowTtl` false leaves the TTL
 * out (the provider's 5-minute default) for platforms that may not accept it.
 */
export function renderCacheControl(
    cache: IrCache | undefined,
    allowTtl: boolean
): { cache_control: Record<string, unknown> } | Record<string, never> {
    if (!cache) return {};
    return {
        cache_control: {
            type: "ephemeral",
            ...(allowTtl && cache.ttl ? { ttl: cache.ttl } : {})
        }
    };
}
