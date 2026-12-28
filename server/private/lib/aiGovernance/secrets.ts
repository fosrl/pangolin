/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

// Secrets detection with gitleaks' default rules, applied the way gitleaks
// applies them: a keyword prefilter, the rule's regex, its secret group, an
// entropy threshold and the allowlists. A port of olm/aigov/secrets.go; keep
// the two in step. Each regex is compiled the first time one of its keywords
// shows up.

import { RE2JS } from "re2js";
import {
    SECRET_GLOBAL_ALLOWLISTS,
    SECRET_RULES,
    type SecretAllowlistDef,
    type SecretRuleDef
} from "@server/lib/aiGovernance/secretRules.gen";
import type { Pacer } from "./pacer";

type Allowlist = {
    target: "secret" | "match" | "line";
    and: boolean;
    regexes: RE2JS[];
    stopwords: string[];
};

type CompiledSecretRule = { regex: RE2JS; allowlists: Allowlist[] };

export type SecretFinding = { ruleId: string; start: number; end: number };

const compiledRules = new Map<string, CompiledSecretRule>();
let globalAllowlists: Allowlist[] | null = null;

function compileAllowlists(defs: SecretAllowlistDef[] = []): Allowlist[] {
    return defs.map((def) => ({
        target: def.target ?? "secret",
        and: def.and ?? false,
        regexes: (def.regexes ?? []).map((r) => RE2JS.compile(r)),
        stopwords: def.stopwords ?? []
    }));
}

function compileRule(def: SecretRuleDef): CompiledSecretRule {
    let rule = compiledRules.get(def.id);
    if (!rule) {
        rule = {
            regex: RE2JS.compile(def.regex),
            allowlists: compileAllowlists(def.allowlists)
        };
        compiledRules.set(def.id, rule);
    }
    return rule;
}

function allows(
    list: Allowlist,
    secret: string,
    match: string,
    line: string
): boolean {
    const target = { secret, match, line }[list.target];
    const regexHit = list.regexes.some((r) => r.matcher(target).find());
    const lower = secret.toLowerCase();
    const stopHit = list.stopwords.some((w) => lower.includes(w));
    if (list.and) {
        return (
            (list.regexes.length === 0 || regexHit) &&
            (list.stopwords.length === 0 || stopHit)
        );
    }
    return regexHit || stopHit;
}

function lineAround(text: string, start: number, end: number): string {
    // lastIndexOf clamps a negative position to 0, so handle the start here.
    const lineStart = start === 0 ? 0 : text.lastIndexOf("\n", start - 1) + 1;
    const lineEnd = text.indexOf("\n", end);
    return text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
}

export function shannonEntropy(text: string): number {
    const counts = new Map<string, number>();
    let total = 0;
    for (const char of text) {
        counts.set(char, (counts.get(char) ?? 0) + 1);
        total++;
    }
    let entropy = 0;
    for (const count of counts.values()) {
        const p = count / total;
        entropy -= p * Math.log2(p);
    }
    return entropy;
}

/**
 * Reports only the first entry of a Secret's data, which is enough to flag a
 * file but would leave the other entries unredacted.
 */
const KUBERNETES_SECRET_RULE = "kubernetes-secret-yaml";

function indentAt(text: string, lineStart: number): number {
    let pos = lineStart;
    while (text[pos] === " " || text[pos] === "\t") pos++;
    return pos - lineStart;
}

/**
 * Extends an entry that ends at `end` over the lines after it that are
 * indented at least as much: its siblings and their values.
 */
function endOfYamlBlock(text: string, start: number, end: number): number {
    const lineStart = start === 0 ? 0 : text.lastIndexOf("\n", start - 1) + 1;
    const indent = indentAt(text, lineStart);
    if (indent === 0) return end;
    for (;;) {
        const newline = text.indexOf("\n", end);
        if (newline === -1) return text.length;
        if (indentAt(text, newline + 1) < indent) return end;
        const next = text.indexOf("\n", newline + 1);
        end = next === -1 ? text.length : next;
    }
}

/**
 * Picks the secret out of a match the way gitleaks does: the rule's secret
 * group, else the first non-empty group, else the whole match without its
 * surrounding newlines.
 */
function secretSpan(
    def: SecretRuleDef,
    text: string,
    matcher: ReturnType<RE2JS["matcher"]>
): [number, number] {
    const groups = matcher.groupCount();
    if (groups >= 1) {
        if (def.secretGroup) {
            return [
                matcher.start(def.secretGroup),
                matcher.end(def.secretGroup)
            ];
        }
        for (let g = 1; g <= groups; g++) {
            const start = matcher.start(g);
            const end = matcher.end(g);
            if (start >= 0 && end > start) return [start, end];
        }
    }
    let start = matcher.start();
    let end = matcher.end();
    while (start < end && text[start] === "\n") start++;
    while (end > start && text[end - 1] === "\n") end--;
    return [start, end];
}

/** The secrets gitleaks' rules find in a text. */
export async function detectSecrets(
    text: string,
    pacer: Pacer
): Promise<SecretFinding[]> {
    if (text.length < 8) return [];
    globalAllowlists ??= compileAllowlists(SECRET_GLOBAL_ALLOWLISTS);

    const findings: SecretFinding[] = [];
    const lower = text.toLowerCase();
    for (const def of SECRET_RULES) {
        if (def.keywords && !def.keywords.some((k) => lower.includes(k))) {
            continue;
        }
        const rule = compileRule(def);
        const matcher = rule.regex.matcher(text);
        while (matcher.find()) {
            if (pacer.due()) await pacer.pause();
            const [start, end] = secretSpan(def, text, matcher);
            if (start < 0 || start === end) continue;
            const secret = text.slice(start, end);
            if (def.entropy && shannonEntropy(secret) <= def.entropy) continue;
            const match = text.slice(matcher.start(), matcher.end());
            const line = lineAround(text, matcher.start(), matcher.end());
            if (
                [...globalAllowlists, ...rule.allowlists].some((list) =>
                    allows(list, secret, match, line)
                )
            ) {
                continue;
            }
            findings.push({
                ruleId: def.id,
                start,
                end:
                    def.id === KUBERNETES_SECRET_RULE
                        ? endOfYamlBlock(text, start, end)
                        : end
            });
        }
        if (pacer.due()) await pacer.pause();
    }
    return findings;
}
