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

// Runs guardrails (secrets, PII detectors, regex rules) over text. The same
// rules as olm/aigov/guardrails.go, so a guardrail does the same thing on a
// device and in the AI gateway; keep the two in step.
//
// Patterns are written by org admins and run on text users send, so they run
// on RE2 (linear time), like olm does. See server/lib/safeRegex.ts.

import { createHash } from "crypto";
import { LRUCache } from "lru-cache";
import type { RE2JS } from "re2js";
import type {
    AiGuardrailAction,
    AiRedactionStrategy
} from "@app/lib/aiAppCatalog";
import { compileGuardrailRegex } from "@server/lib/aiGovernance/guardrailRegex";
import type {
    AiPolicyGuardrails,
    AiPolicyRegexRule
} from "@server/lib/aiGovernance/policy";
import { Pacer } from "./pacer";
import { detectSecrets } from "./secrets";

type CompiledRule = {
    rule: AiPolicyRegexRule;
    regex: RE2JS;
    allowedValues: Set<string>;
};

export type CompiledGuardrails = {
    secretsAction: AiGuardrailAction | null;
    rules: CompiledRule[];
    /** Rules that could not be compiled and are not run. */
    problems: string[];
    /** Digests of long strings nothing matched in (see inspectText). */
    clean: LRUCache<string, true>;
};

type Finding = {
    rule: string;
    action: AiGuardrailAction;
    start: number;
    end: number;
    replacement: string;
};

/** Names of the rules that matched a request, by what they did. */
export class Verdict {
    readonly blocking = new Set<string>();
    readonly redacted = new Set<string>();
    readonly detected = new Set<string>();

    get blocked(): boolean {
        return this.blocking.size > 0;
    }

    /** Every rule that matched. */
    get rules(): string[] {
        return [
            ...new Set([...this.blocking, ...this.redacted, ...this.detected])
        ];
    }

    add(finding: Finding) {
        const into = {
            block: this.blocking,
            redact: this.redacted,
            detect: this.detected
        }[finding.action];
        into.add(finding.rule);
    }
}

// Chat clients resend the whole conversation with every message. Remembering
// which strings had no match means only the new ones are scanned.
const MAX_CLEAN_STRINGS = 5000;
const MIN_REMEMBERED_LENGTH = 512;

export function compileGuardrails(
    guardrails: AiPolicyGuardrails
): CompiledGuardrails {
    const rules: CompiledRule[] = [];
    const problems: string[] = [];
    for (const rule of guardrails.regex) {
        const compiled = compileGuardrailRegex(rule.pattern, rule.flags);
        if ("error" in compiled) {
            problems.push(`${rule.name}: ${compiled.error}`);
            continue;
        }
        rules.push({
            rule,
            regex: compiled.regex,
            allowedValues: new Set(
                rule.allowedValues.map((v) => v.toLowerCase())
            )
        });
    }
    return {
        secretsAction: guardrails.secrets?.action ?? null,
        rules,
        problems,
        clean: new LRUCache({ max: MAX_CLEAN_STRINGS })
    };
}

/**
 * Whether a match, ignoring spaces and dashes, is 13 to 19 digits that start
 * like a card network's numbers (2 to 6) and pass the Luhn checksum.
 */
export function isCardNumber(match: string): boolean {
    const digits = match.replace(/[ -]/g, "");
    if (!/^[2-6]\d{12,18}$/.test(digits)) return false;
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
        let digit = Number(digits[digits.length - 1 - i]);
        if (i % 2 === 1) {
            digit *= 2;
            if (digit > 9) digit -= 9;
        }
        sum += digit;
    }
    return sum % 10 === 0;
}

function redaction(
    entityType: string,
    strategy: AiRedactionStrategy,
    match: string
): string {
    const label = entityType || "REDACTED";
    switch (strategy) {
        case "mask":
            return `[${label}:${"*".repeat(Math.min([...match].length, 16))}]`;
        case "hash": {
            const hash = createHash("sha256").update(match).digest("hex");
            return `[${label}:${hash.slice(0, 8)}]`;
        }
        default:
            return `[${label}]`;
    }
}

async function findAll(
    guardrails: CompiledGuardrails,
    text: string,
    pacer: Pacer
): Promise<Finding[]> {
    const findings: Finding[] = [];
    for (const { rule, regex, allowedValues } of guardrails.rules) {
        const matcher = regex.matcher(text);
        while (matcher.find()) {
            if (pacer.due()) await pacer.pause();
            const start = matcher.start();
            const end = matcher.end();
            if (start === end) continue;
            const match = text.slice(start, end);
            if (allowedValues.has(match.toLowerCase())) continue;
            if (rule.validate === "card" && !isCardNumber(match)) continue;
            findings.push({
                rule: rule.name,
                action: rule.action,
                start,
                end,
                replacement: redaction(
                    rule.entityType,
                    rule.redactionStrategy,
                    match
                )
            });
        }
        if (pacer.due()) await pacer.pause();
    }
    if (guardrails.secretsAction) {
        for (const { ruleId, start, end } of await detectSecrets(text, pacer)) {
            findings.push({
                rule: ruleId,
                action: guardrails.secretsAction,
                start,
                end,
                replacement: `[SECRET:${ruleId}]`
            });
        }
    }
    return findings;
}

/**
 * Replaces each finding's span. Where spans overlap, the one that starts
 * first (then the longest) wins and also covers the rest of the other.
 */
function applyRedactions(text: string, findings: Finding[]): string {
    const sorted = [...findings].sort(
        (a, b) => a.start - b.start || b.end - a.end
    );
    let out = "";
    let pos = 0;
    for (const { start, end, replacement } of sorted) {
        if (start < pos) {
            pos = Math.max(pos, end);
            continue;
        }
        out += text.slice(pos, start) + replacement;
        pos = end;
    }
    return out + text.slice(pos);
}

/**
 * Checks a text, adds what matched to the verdict and returns the text with
 * redactions applied.
 */
export async function inspectText(
    guardrails: CompiledGuardrails,
    text: string,
    verdict: Verdict,
    pacer: Pacer
): Promise<string> {
    const digest =
        text.length >= MIN_REMEMBERED_LENGTH
            ? createHash("sha256").update(text).digest("base64")
            : null;
    if (digest && guardrails.clean.get(digest)) return text;

    const findings = await findAll(guardrails, text, pacer);
    if (findings.length === 0) {
        if (digest) guardrails.clean.set(digest, true);
        return text;
    }
    for (const finding of findings) verdict.add(finding);
    const redact = findings.filter((f) => f.action === "redact");
    return redact.length > 0 ? applyRedactions(text, redact) : text;
}
