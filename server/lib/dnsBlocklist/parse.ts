// Parsing of domain lists. Kept free of imports so it is cheap to test.
//
// Lists come in many formats. Each line is read as one of:
//   hosts            0.0.0.0 example.com [more.example.com ...]
//   plain            example.com, *.example.com, .example.com
//   AdGuard / ABP    ||example.com^, ||example.com^$important,
//                    @@||example.com^ (exception), example.com^
//   dnsmasq          address=/example.com/0.0.0.0, server=/example.com/,
//                    local=/example.com/
//   unbound          local-zone: "example.com" always_nxdomain,
//                    local-data: "example.com A 0.0.0.0"
//   BIND             zone "example.com" { type master; ... };
//   RPZ              example.com CNAME . / *.example.com CNAME .
// Comments ("#", "!", "//"), adblock headers and RPZ/zone headers are ignored.
// Rules that can't be expressed as "this domain and its subdomains" (regexes,
// cosmetic and URL rules, most AdGuard modifiers) are counted as skipped.

// Names that appear in hosts files but are not domains to block.
const IGNORED_HOSTS = new Set([
    "localhost",
    "localhost.localdomain",
    "local",
    "broadcasthost",
    "ip6-localhost",
    "ip6-loopback",
    "ip6-localnet",
    "ip6-mcastprefix",
    "ip6-allnodes",
    "ip6-allrouters",
    "ip6-allhosts",
    "0.0.0.0"
]);

const HOSTNAME_RE =
    /^(?=.{3,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z][a-z0-9-]{1,62}$/;
const IP_RE = /^[0-9a-f.:]+$/i;

// AdGuard DNS modifiers that keep a rule meaning "block this domain". Rules
// with any other modifier (client or record type filters, rewrites, browser
// content types) are skipped rather than widened into a full domain block.
const SAFE_ADBLOCK_MODIFIERS = new Set(["important", "all", "document", "doc"]);

/**
 * Normalizes and validates one domain. Returns null when it is not a usable
 * domain name.
 */
export function normalizeDomain(raw: string): string | null {
    let d = raw.trim().toLowerCase();
    if (d.endsWith(".")) d = d.slice(0, -1);
    if (!d || IGNORED_HOSTS.has(d) || !HOSTNAME_RE.test(d)) return null;
    return d;
}

/**
 * Like normalizeDomain, but also accepts the wildcard spellings lists use for
 * "this domain and everything under it" ("*.example.com", ".example.com"),
 * which is what every entry means here anyway.
 */
function normalizeEntry(raw: string): string | null {
    let d = raw.trim();
    if (d.startsWith("*.")) d = d.slice(2);
    else if (d.startsWith(".")) d = d.slice(1);
    return normalizeDomain(d);
}

/** What one line of a list turned out to be. */
type LineResult =
    | { kind: "ignore" }
    | { kind: "skip" }
    | { kind: "domains"; domains: string[] }
    | { kind: "exception"; domain: string };

const IGNORE: LineResult = { kind: "ignore" };
const SKIP: LineResult = { kind: "skip" };

function domainsResult(candidates: string[]): LineResult {
    const domains: string[] = [];
    for (const c of candidates) {
        const d = normalizeEntry(c);
        if (d) domains.push(d);
    }
    return domains.length > 0 ? { kind: "domains", domains } : SKIP;
}

/**
 * Removes a trailing comment. A "#" only starts a comment at the start of the
 * line or after whitespace; elsewhere it is part of an adblock cosmetic rule
 * ("example.com##.banner"), which the caller has to see to skip.
 */
function stripComment(line: string): string {
    for (let i = 0; i < line.length; i++) {
        if (line[i] === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
            return line.slice(0, i);
        }
    }
    return line;
}

/** "||example.com^$important" and friends. */
function parseAdblockRule(rule: string): LineResult {
    let body = rule;
    let exception = false;
    if (body.startsWith("@@")) {
        exception = true;
        body = body.slice(2);
    }

    const dollar = body.indexOf("$");
    if (dollar !== -1) {
        const modifiers = body
            .slice(dollar + 1)
            .split(",")
            .map((m) => m.trim().toLowerCase());
        if (!modifiers.every((m) => SAFE_ADBLOCK_MODIFIERS.has(m))) {
            return SKIP;
        }
        body = body.slice(0, dollar);
    }

    if (body.startsWith("||")) {
        body = body.slice(2);
    } else if (body.startsWith("|")) {
        // "|https://example.com/" style rules match URLs, not domains
        return SKIP;
    }
    if (body.endsWith("|")) body = body.slice(0, -1);
    if (!body.endsWith("^")) return SKIP;
    body = body.slice(0, -1);

    const domain = normalizeEntry(body);
    if (!domain) return SKIP;
    return exception
        ? { kind: "exception", domain }
        : { kind: "domains", domains: [domain] };
}

function parseLine(rawLine: string): LineResult {
    const trimmed = rawLine.trim();
    if (!trimmed) return IGNORE;

    // Comments and headers
    if (
        trimmed.startsWith("!") ||
        trimmed.startsWith("//") ||
        trimmed.startsWith(";") ||
        (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
        return IGNORE;
    }

    const line = stripComment(trimmed).trim();
    if (!line) return IGNORE;

    // dnsmasq: address=/a.com/b.com/0.0.0.0, address=/a.com/#, server=/a.com/,
    // local=/a.com/
    const dnsmasq = /^(address|server|local)=\/(.*)\/([^/]*)$/i.exec(line);
    if (dnsmasq) {
        // server=/a.com/1.1.1.1 forwards rather than blocks
        if (dnsmasq[1].toLowerCase() === "server" && dnsmasq[3]) return SKIP;
        return domainsResult(dnsmasq[2].split("/"));
    }

    // unbound: local-zone: "a.com" always_nxdomain / local-data: "a.com A 0.0.0.0"
    const unbound = /^local-(zone|data):\s*"([^"\s]+)[^"]*"\s*(\S*)/i.exec(
        line
    );
    if (unbound) {
        // transparent zones answer normally
        const kind = unbound[3].toLowerCase();
        if (
            unbound[1].toLowerCase() === "zone" &&
            kind.endsWith("transparent")
        ) {
            return SKIP;
        }
        return domainsResult([unbound[2]]);
    }

    // BIND: zone "a.com" { type master; file "null.zone"; };
    const bind = /^zone\s+"([^"]+)"/i.exec(line);
    if (bind) return domainsResult([bind[1]]);

    // Adblock cosmetic and scriptlet rules: "example.com##.ad", "#@#", "#$#"
    if (line.includes("#")) return SKIP;

    // Adblock network rules: "||a.com^", "@@||a.com^", "a.com^$important"
    if (
        line.startsWith("|") ||
        line.startsWith("@@") ||
        /\^\|?(\$[^$]*)?$/.test(line)
    ) {
        return parseAdblockRule(line);
    }

    // RPZ and zone file headers ($TTL, $ORIGIN, "@ IN SOA ...")
    if (line.startsWith("$") || line.startsWith("@")) return IGNORE;

    // Regexes (Pi-hole regex lists, AdGuard /.../ rules) and URLs
    if (line.startsWith("/") || /[()\\$^|[\]{}+?\/=]/.test(line)) return SKIP;

    let tokens = line.split(/\s+/);

    // RPZ: "a.com CNAME ." blocks; other record types or targets don't map to
    // a block.
    const cnameAt = tokens.findIndex((t) => t.toUpperCase() === "CNAME");
    if (cnameAt > 0) {
        const target = tokens[cnameAt + 1];
        if (target === "." || target === "*.") {
            return domainsResult([tokens[0]]);
        }
        return SKIP;
    }

    // hosts: the first token is the address being mapped
    if (tokens.length > 1 && IP_RE.test(tokens[0])) {
        tokens = tokens.slice(1);
    }
    return domainsResult(tokens);
}

/** The result of parsing a list. */
export type ParsedList = {
    /** Domains the list names. */
    domains: Set<string>;
    /** Domains named as exceptions ("@@||example.com^"). */
    exceptions: Set<string>;
    /** Rule lines that could not be turned into domains. */
    skipped: number;
};

/** Parses a list in any of the formats described at the top of this file. */
export function parseList(text: string): ParsedList {
    const domains = new Set<string>();
    const exceptions = new Set<string>();
    let skipped = 0;
    for (const line of text.split(/\r?\n/)) {
        const result = parseLine(line);
        switch (result.kind) {
            case "domains":
                for (const d of result.domains) domains.add(d);
                break;
            case "exception":
                exceptions.add(result.domain);
                break;
            case "skip":
                skipped++;
                break;
        }
    }
    return { domains, exceptions, skipped };
}

/**
 * Whether name, or one of its parent domains, is in the set. Matches the
 * device side: a single-label parent such as a bare TLD is never checked.
 */
export function domainOrParentIn(
    name: string,
    set: ReadonlySet<string>
): boolean {
    if (set.size === 0) return false;
    let i = 0;
    for (;;) {
        const suffix = name.slice(i);
        if (!suffix.includes(".")) return false;
        if (set.has(suffix)) return true;
        const dot = name.indexOf(".", i);
        if (dot === -1) return false;
        i = dot + 1;
    }
}

/**
 * The domains a parsed list contributes. For a block list, exceptions remove
 * the domains they cover within the same list. For an allow list both plain
 * entries and exceptions mean "allow", so allow lists in AdGuard's "@@" form
 * work as well.
 */
export function listDomains(
    parsed: ParsedList,
    listType: "block" | "allow"
): Set<string> {
    if (listType === "allow") {
        return new Set([...parsed.domains, ...parsed.exceptions]);
    }
    if (parsed.exceptions.size === 0) return parsed.domains;
    const out = new Set<string>();
    for (const d of parsed.domains) {
        if (!domainOrParentIn(d, parsed.exceptions)) out.add(d);
    }
    return out;
}

/**
 * Extracts the domains a block list names, in any supported format, with its
 * own exceptions applied.
 */
export function parseDomains(text: string): Set<string> {
    return listDomains(parseList(text), "block");
}
