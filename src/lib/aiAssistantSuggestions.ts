/**
 * The questions the assistant panel suggests in an empty chat, picked for the
 * dashboard page the user is on. Each is something the assistant can do with
 * its tools (look something up in the user's own setup, or make a change),
 * not a docs question. Values are keys in messages/en-US.json.
 */

export type SuggestionSection =
    | "general"
    | "sites"
    | "publicResources"
    | "privateResources"
    | "clients"
    | "access"
    | "logs"
    | "domains"
    | "monitoring"
    | "admin";

export const SUGGESTIONS: Record<SuggestionSection, readonly string[]> = {
    general: [
        "askAiSuggestGeneral1",
        "askAiSuggestGeneral2",
        "askAiSuggestGeneral3",
        "askAiSuggestGeneral4"
    ],
    sites: ["askAiSuggestSites1", "askAiSuggestSites2", "askAiSuggestSites3"],
    publicResources: [
        "askAiSuggestPublic1",
        "askAiSuggestPublic2",
        "askAiSuggestPublic3"
    ],
    privateResources: [
        "askAiSuggestPrivate1",
        "askAiSuggestPrivate2",
        "askAiSuggestPrivate3"
    ],
    clients: [
        "askAiSuggestClients1",
        "askAiSuggestClients2",
        "askAiSuggestClients3"
    ],
    access: [
        "askAiSuggestAccess1",
        "askAiSuggestAccess2",
        "askAiSuggestAccess3"
    ],
    logs: ["askAiSuggestLogs1", "askAiSuggestLogs2", "askAiSuggestLogs3"],
    domains: [
        "askAiSuggestDomains1",
        "askAiSuggestDomains2",
        "askAiSuggestDomains3"
    ],
    monitoring: [
        "askAiSuggestMonitoring1",
        "askAiSuggestMonitoring2",
        "askAiSuggestMonitoring3"
    ],
    admin: ["askAiSuggestAdmin1", "askAiSuggestAdmin2", "askAiSuggestAdmin3"]
};

/** suggestions that ask the assistant to change something */
export const CHANGE_SUGGESTIONS: ReadonlySet<string> = new Set([
    "askAiSuggestGeneral3",
    "askAiSuggestSites2",
    "askAiSuggestPublic2",
    "askAiSuggestPublic3",
    "askAiSuggestPrivate1",
    "askAiSuggestPrivate3",
    "askAiSuggestClients3",
    "askAiSuggestAccess3",
    "askAiSuggestDomains3",
    "askAiSuggestMonitoring2",
    "askAiSuggestMonitoring3"
]);

/**
 * The suggestions to show on a dashboard path. A read-only assistant
 * (ai_assistant.read_only) only gets the ones that look something up.
 */
export function suggestionsFor(
    pathname: string,
    { readOnly = false }: { readOnly?: boolean } = {}
): readonly string[] {
    const keys = SUGGESTIONS[suggestionSection(pathname)];
    return readOnly ? keys.filter((k) => !CHANGE_SUGGESTIONS.has(k)) : keys;
}

/** which suggestions fit a dashboard path, e.g. /acme/settings/sites/s1 */
export function suggestionSection(pathname: string): SuggestionSection {
    const segments = pathname.split("?")[0].split("/").filter(Boolean);
    if (segments[0] === "admin") return "admin";
    if (segments[1] !== "settings") return "general";
    const [section, sub] = segments.slice(2);
    switch (section) {
        case "sites":
            return "sites";
        case "resources":
            return sub === "private" ? "privateResources" : "publicResources";
        case "clients":
            return "clients";
        case "access":
        case "idp":
            return "access";
        case "logs":
            return "logs";
        case "domains":
            return "domains";
        case "health-checks":
        case "alerting":
            return "monitoring";
        default:
            return "general";
    }
}
