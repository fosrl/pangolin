import { getRequestConfig } from "next-intl/server";
import { getUserLocale } from "../services/locale";
import { defaultLocale, type Locale } from "./config";

type Messages = { [key: string]: string | Messages };

// Locale files can lag behind en-US.json until the next translation run
// (see docs/translations.md), so missing keys fall back to English instead
// of rendering the raw key.
function withFallback(fallback: Messages, messages: Messages): Messages {
    const out: Messages = { ...fallback };
    for (const [key, value] of Object.entries(messages)) {
        const base = out[key];
        out[key] =
            typeof value === "object" && typeof base === "object"
                ? withFallback(base, value)
                : value;
    }
    return out;
}

// Not cached in dev, so edits to messages/*.json show up without a restart.
const loaded = new Map<Locale, Messages>();
const cache = process.env.NODE_ENV === "production";

async function loadMessages(locale: Locale): Promise<Messages> {
    const cached = loaded.get(locale);
    if (cached) return cached;
    const own: Messages = (await import(`../../messages/${locale}.json`))
        .default;
    const messages =
        locale === defaultLocale
            ? own
            : withFallback(await loadMessages(defaultLocale), own);
    if (cache) loaded.set(locale, messages);
    return messages;
}

export default getRequestConfig(async () => {
    const locale = await getUserLocale();

    return {
        locale,
        messages: await loadMessages(locale)
    };
});
