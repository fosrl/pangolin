import { z } from "zod";
import { existsSync } from "node:fs";
import { portRangeStringSchema } from "@server/lib/ip";
import { checkCidrAliasForDestination } from "@server/lib/cidrAlias";
import { MaintenanceSchema } from "#dynamic/lib/blueprints/MaintenanceSchema";
import { MtlsSchema } from "#dynamic/lib/blueprints/MtlsSchema";
import { resourceModeSupportsMtls } from "@server/lib/mtlsModes";
import { isValidRegionId } from "@server/db/regions";
import { isValidHttpMethodList } from "@server/lib/validators";
import { routePathSchema, wildcardSubdomainSchema } from "@server/lib/schemas";
import config from "@server/lib/config";
import {
    aiBudgetPeriodSchema,
    aiBudgetUnitSchema
} from "@server/routers/aiBudget/validation";
import {
    AI_GUARDRAIL_ACTIONS,
    AI_PII_TYPES,
    AI_REDACTION_STRATEGIES,
    AI_REGEX_FLAGS,
    aiRegexPatternError
} from "@app/lib/aiAppCatalog";
import { MAX_AI_REGEX_RULES } from "@server/lib/aiGovernance/guardrails";

const maxmindDbPath = config.getRawConfig().server.maxmind_db_path;
const maxmindAsnPath = config.getRawConfig().server.maxmind_asn_path;

const hasMaxmindCountryDb =
    typeof maxmindDbPath === "string" &&
    maxmindDbPath.length > 0 &&
    existsSync(maxmindDbPath);

const hasMaxmindAsnDb =
    typeof maxmindAsnPath === "string" &&
    maxmindAsnPath.length > 0 &&
    existsSync(maxmindAsnPath);

export const SiteSchema = z.object({
    name: z.string().min(1).max(100),
    "docker-socket-enabled": z.boolean().optional().default(true)
});

// A malformed hostname (e.g. stray whitespace) is silently accepted here but
// fails to parse as a URL when newt builds the health check request, which
// takes the target out of the routing pool and breaks the resource entirely
// (see #3677). Validate eagerly so blueprints reject it up front instead.
const healthCheckHostnameSchema = z
    .string()
    .trim()
    .min(1)
    .refine((val) => !/\s/.test(val), {
        message: "Hostname must not contain whitespace"
    })
    .refine(
        (val) => {
            if (z.union([z.ipv4(), z.ipv6()]).safeParse(val).success) {
                return true;
            }
            const hostnameRegex =
                /^(?:[a-zA-Z0-9_](?:[a-zA-Z0-9_-]{0,61}[a-zA-Z0-9_])?\.)*[a-zA-Z0-9_](?:[a-zA-Z0-9_-]{0,61}[a-zA-Z0-9_])?$/;
            return hostnameRegex.test(val);
        },
        {
            message:
                "Hostname must be a valid IP address or hostname (no spaces or invalid characters)"
        }
    );

export const TargetHealthCheckSchema = z.object({
    name: z.string().optional(),
    hostname: healthCheckHostnameSchema,
    port: z.int().min(1).max(65535),
    enabled: z.boolean().optional().default(true),
    path: z.string().optional().default("/"),
    scheme: z.string().optional(),
    mode: z.string().default("http"),
    interval: z.int().default(30),
    "unhealthy-interval": z.int().default(30),
    unhealthyInterval: z.int().optional(), // deprecated alias
    timeout: z.int().default(5),
    headers: z
        .array(z.object({ name: z.string(), value: z.string() }))
        .nullable()
        .optional()
        .default(null),
    "follow-redirects": z.boolean().default(true),
    followRedirects: z.boolean().optional(), // deprecated alias
    method: z.string().optional(),
    status: z.int().optional(),
    "healthy-threshold": z.int().min(1).optional().default(1),
    "unhealthy-threshold": z.int().min(1).optional().default(1)
});

// Schema for individual target within a resource
export const TargetSchema = z.object({
    // Stable identity within the resource: a named target keeps its row when
    // other targets are added, removed or reordered.
    name: z.string().min(1).max(255).optional(),
    site: z.string().optional(),
    method: z.enum(["http", "https", "h2c"]).optional(),
    hostname: z.string(),
    port: z.int().min(1).max(65535),
    enabled: z.boolean().optional().default(true),
    "internal-port": z.int().min(1).max(65535).optional(),
    path: routePathSchema.optional(),
    "path-match": z.enum(["exact", "prefix", "regex"]).optional().nullable(),
    healthcheck: TargetHealthCheckSchema.optional(),
    rewritePath: z.string().optional(), // deprecated alias
    "rewrite-path": z.string().optional(),
    "rewrite-match": z
        .enum(["exact", "prefix", "regex", "stripPrefix"])
        .optional()
        .nullable(),
    priority: z.int().min(1).max(1000).optional().default(100)
});
export type TargetData = z.infer<typeof TargetSchema>;

// A 6-digit PIN. Strings keep leading zeros ("012345"); numbers are still
// accepted for configs written as `pincode: 123456`. Normalized to a string,
// which is what the PIN API (`^\d{6}$`) and hashing expect.
const PincodeSchema = z.union([
    z.string().regex(/^\d{6}$/),
    z.number().int().min(100000).max(999999).transform(String)
]);

export const AuthSchema = z.object({
    pincode: PincodeSchema.optional(),
    password: z.string().min(1).optional(),
    "basic-auth": z
        .object({
            user: z.string().min(1),
            password: z.string().min(1),
            extendedCompatibility: z.boolean().default(true)
        })
        .optional(),
    "sso-enabled": z.boolean().optional().default(false),
    "sso-roles": z
        .array(z.string())
        .optional()
        .default([])
        .refine((roles) => !roles.includes("Admin"), {
            error: "Admin role cannot be included in sso-roles"
        }),
    "sso-users": z.array(z.string()).optional().default([]),
    "whitelist-users": z.array(z.email()).optional().default([]),
    "auto-login-idp": z.int().positive().optional(),
    mtls: MtlsSchema.optional()
});

// The shape MtlsSchema has where mTLS is supported; the open-source schema is
// empty, so callers read the fields through this type.
export type BlueprintMtls = {
    enabled?: boolean;
    "ca-certificates"?: string[];
};

/**
 * A resource's mTLS settings: under 'auth' like the other auth methods, or
 * the deprecated top-level 'mtls'.
 */
export function getBlueprintResourceMtls(resource: {
    auth?: { mtls?: unknown };
    mtls?: unknown;
}): BlueprintMtls | undefined {
    return (resource.auth?.mtls ?? resource.mtls) as BlueprintMtls | undefined;
}

export const RuleSchema = z
    .object({
        action: z.enum(["allow", "deny", "pass"]),
        match: z.enum([
            "cidr",
            "path",
            "ip",
            "country",
            "country_is_not",
            "asn",
            "region",
            "method"
        ]),
        value: z.coerce.string(),
        priority: z.int().optional(),
        enabled: z.boolean().optional().default(true)
    })
    .refine(
        (rule) => {
            if (rule.match === "ip") {
                // Check if it's a valid IP address (v4 or v6)
                return z.union([z.ipv4(), z.ipv6()]).safeParse(rule.value)
                    .success;
            }
            return true;
        },
        {
            path: ["value"],
            message: "Value must be a valid IP address when match is 'ip'"
        }
    )
    .refine(
        (rule) => {
            if (rule.match === "cidr") {
                // Check if it's a valid CIDR (v4 or v6)
                return z.union([z.cidrv4(), z.cidrv6()]).safeParse(rule.value)
                    .success;
            }
            return true;
        },
        {
            path: ["value"],
            message: "Value must be a valid CIDR notation when match is 'cidr'"
        }
    )
    .refine(
        (rule) => {
            if (rule.match === "country" || rule.match === "country_is_not") {
                if (!hasMaxmindCountryDb) {
                    return false;
                }
                // Check if it's a valid 2-letter country code or "ALL"
                return /^[A-Z]{2}$/.test(rule.value) || rule.value === "ALL";
            }
            return true;
        },
        {
            path: ["value"],
            message:
                "Country rules require a valid existing server.maxmind_db_path and value must be a 2-letter country code or 'ALL'"
        }
    )
    .refine(
        (rule) => {
            if (rule.match === "asn") {
                if (!hasMaxmindCountryDb || !hasMaxmindAsnDb) {
                    return false;
                }
                // Check if it's either AS<number> format or "ALL"
                const asNumberPattern = /^AS\d+$/i;
                return asNumberPattern.test(rule.value) || rule.value === "ALL";
            }
            return true;
        },
        {
            path: ["value"],
            message:
                "ASN rules require valid existing server.maxmind_db_path and server.maxmind_asn_path, and value must be 'AS<number>' format or 'ALL'"
        }
    )
    .refine(
        (rule) => {
            if (rule.match === "region") {
                return isValidRegionId(rule.value);
            }
            return true;
        },
        {
            path: ["value"],
            message:
                "Value must be a valid UN M.49 region or subregion ID when match is 'region'"
        }
    )
    .refine(
        (rule) => {
            if (rule.match === "method") {
                return isValidHttpMethodList(rule.value);
            }
            return true;
        },
        {
            path: ["value"],
            message:
                "Value must be a comma-separated list of HTTP methods when match is 'method', e.g. 'POST,PUT'"
        }
    );

export const HeaderSchema = z.object({
    name: z.string().min(1),
    value: z.string().min(1)
});

export const AiProviderAttachmentSchema = z
    .object({
        provider: z.string().min(1),
        "access-mode": z
            .enum(["inherit", "select"])
            .optional()
            .default("inherit"),
        enabled: z.boolean().optional().default(true),
        models: z.array(z.string()).optional().default([])
    })
    .refine(
        (provider) => {
            if (provider.models.length === 0) {
                return true;
            }
            return provider["access-mode"] === "select";
        },
        {
            path: ["models"],
            error: "'models' can only be set on a provider with access-mode 'select'"
        }
    );

export const AiBudgetSchema = z.object({
    amount: z.number().positive(),
    unit: aiBudgetUnitSchema,
    period: aiBudgetPeriodSchema.optional().default("monthly"),
    enabled: z.boolean().optional().default(true)
});

const aiBudgetArraySchema = z.array(AiBudgetSchema).refine(
    (budgets) => {
        const keys = budgets.map((b) => `${b.unit}::${b.period}`);
        return keys.length === new Set(keys).size;
    },
    {
        message:
            "'ai-budget' entries must not overlap: only one budget per unit/period combination is allowed"
    }
);

// No default here: an object with only 'targets' set must remain
// recognized as a targets-only resource by isTargetsOnlyResource().
export const AiBudgetListSchema = aiBudgetArraySchema.optional();

export const AiBudgetListSchemaWithDefault = aiBudgetArraySchema
    .optional()
    .default([]);

const regexPatternSchema = z
    .string()
    .min(1)
    .max(1000)
    .superRefine((pattern, ctx) => {
        const error = aiRegexPatternError(pattern);
        if (error) ctx.addIssue({ code: "custom", message: error });
    });

// The resource's AI guardrails (one aiGuardrails row). Declarative like
// 'ai-budget': leaving it out removes the resource's guardrails.
export const AiGuardrailsSchema = z.strictObject({
    enabled: z.boolean().optional().default(true),
    secrets: z
        .strictObject({
            enabled: z.boolean().optional().default(true),
            action: z.enum(AI_GUARDRAIL_ACTIONS).optional().default("block")
        })
        .optional(),
    pii: z
        .array(
            z.strictObject({
                type: z.enum(AI_PII_TYPES),
                action: z.enum(AI_GUARDRAIL_ACTIONS),
                pattern: regexPatternSchema.optional(),
                "allowed-values": z
                    .array(z.string().max(1000))
                    .max(500)
                    .optional()
            })
        )
        .max(AI_PII_TYPES.length)
        .refine(
            (detectors) =>
                new Set(detectors.map((d) => d.type)).size === detectors.length,
            { message: "'pii' must not list a type twice" }
        )
        .optional()
        .default([]),
    regex: z
        .array(
            z.strictObject({
                name: z.string().trim().min(1).max(255),
                pattern: regexPatternSchema,
                flags: z.enum(AI_REGEX_FLAGS).optional().default(""),
                action: z
                    .enum(AI_GUARDRAIL_ACTIONS)
                    .optional()
                    .default("block"),
                "redaction-strategy": z
                    .enum(AI_REDACTION_STRATEGIES)
                    .optional()
                    .default("replace"),
                "entity-type": z
                    .string()
                    .trim()
                    .max(64)
                    .regex(/^[A-Za-z0-9_]*$/)
                    .optional()
                    .default(""),
                "allowed-values": z
                    .array(z.string().max(1000))
                    .max(500)
                    .optional()
                    .default([])
            })
        )
        .max(MAX_AI_REGEX_RULES)
        .optional()
        .default([])
});

export const AuthDaemonSchema = z
    .object({
        pam: z.enum(["passthrough", "push"]).optional().default("passthrough"),
        mode: z.enum(["site", "remote", "native"]).optional().default("site"),
        port: z.int().min(1).max(65535).optional()
    })
    .refine(
        (data) => {
            if (data.mode === "remote") {
                return data.port !== undefined;
            }
            return true;
        },
        {
            path: ["port"],
            message: "port is required when auth-daemon mode is 'remote'"
        }
    );

// A full-domain must be made of hostname labels ("*" is allowed as a label;
// where it may appear is checked by the resource schemas). Anything else
// would end up in a Traefik Host() rule and certificate requests verbatim.
const fullDomainSchema = z
    .string()
    .refine(
        (val) =>
            val === "" ||
            val
                .split(".")
                .every(
                    (label) =>
                        label === "*" ||
                        /^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(label)
                ),
        { message: "full-domain must be a valid hostname" }
    );

// Schema for individual resource
export const PublicResourceSchema = z
    .object({
        name: z.string().optional(),
        protocol: z
            .enum(["http", "tcp", "udp", "ssh", "rdp", "vnc"])
            .optional(), // this was the old one and is now DEPRECATED in favor of the mode
        mode: z
            .enum(["http", "tcp", "udp", "ssh", "rdp", "vnc", "inference"])
            .optional(),
        policy: z.string().optional(),
        ssl: z.boolean().optional(),
        scheme: z.enum(["http", "https"]).optional(),
        "full-domain": fullDomainSchema.optional(),
        "match-base-domain": z.boolean().optional(),
        "proxy-port": z.int().min(1).max(65535).optional(),
        enabled: z.boolean().optional(),
        targets: z.array(TargetSchema.nullable()).optional().default([]),
        auth: AuthSchema.optional(),
        "host-header": z.string().optional(),
        "forward-identity-headers": z.boolean().optional(),
        "request-logging": z.boolean().optional(),
        "tls-server-name": z.string().optional(),
        "load-balancing-strategy": z
            .enum(["wrr", "p2c", "hrw", "leasttime"])
            .optional(),
        "request-headers": z.array(HeaderSchema).optional(),
        "response-headers": z.array(HeaderSchema).optional(),
        headers: z.array(HeaderSchema).optional(), // deprecated alias for request-headers
        requestHeaders: z.array(HeaderSchema).optional(), // deprecated alias for request-headers
        responseHeaders: z.array(HeaderSchema).optional(), // deprecated alias for response-headers
        rules: z.array(RuleSchema).optional(),
        maintenance: MaintenanceSchema.optional(),
        mtls: MtlsSchema.optional(), // deprecated alias for auth.mtls
        "auth-daemon": AuthDaemonSchema.optional(),
        "rdp-entra-device-id": z.guid().optional(),
        "rdp-sign-in-methods": z.enum(["both", "entra", "password"]).optional(),
        "proxy-protocol": z.boolean().optional(),
        "proxy-protocol-version": z.int().min(1).optional(),
        labels: z.array(z.string().min(1)).optional(),
        "ai-providers": z.array(AiProviderAttachmentSchema).optional(),
        "ai-translation": z.boolean().optional(),
        "ai-budget": AiBudgetListSchema,
        "ai-guardrails": AiGuardrailsSchema.optional()
    })
    .refine(
        (resource) => {
            const names = resource.targets
                .map((target) => target?.name)
                .filter((name) => name !== undefined);
            return names.length === new Set(names).size;
        },
        {
            path: ["targets"],
            error: "Target names must be unique within a resource"
        }
    )
    .refine(
        (resource) => {
            if (isTargetsOnlyResource(resource)) {
                return true;
            }

            // Otherwise, require name and protocol/mode for full resource definition
            return (
                resource.name !== undefined &&
                (resource.mode !== undefined || resource.protocol !== undefined)
            );
        },
        {
            path: ["name", "protocol"],
            error: "Resource must either be targets-only (only 'targets' field) or have both 'name' and 'protocol' fields at a minimum"
        }
    )
    .refine(
        (resource) => {
            if (isTargetsOnlyResource(resource)) {
                return true;
            }

            // If protocol/mode is http, all targets must have method field
            if ((resource.mode ?? resource.protocol) === "http") {
                return resource.targets.every(
                    (target) => target == null || target.method !== undefined
                );
            }
            return true;
        },
        {
            path: ["targets"],
            error: "When protocol is 'http', all targets must have a 'method' field"
        }
    )
    .refine(
        (resource) => {
            if (isTargetsOnlyResource(resource)) {
                return true;
            }

            // If protocol/mode is tcp or udp, no target should have method field
            const effectiveProtocol1 = resource.mode ?? resource.protocol;
            if (effectiveProtocol1 === "tcp" || effectiveProtocol1 === "udp") {
                return resource.targets.every(
                    (target) => target == null || target.method === undefined
                );
            }
            return true;
        },
        {
            path: ["targets"],
            error: "When protocol is 'tcp' or 'udp', targets must not have a 'method' field"
        }
    )
    .refine(
        (resource) => {
            if (isTargetsOnlyResource(resource)) {
                return true;
            }

            const effectiveProtocol = resource.mode ?? resource.protocol;
            if (effectiveProtocol !== "ssh") {
                return true;
            }

            const authDaemonMode = resource["auth-daemon"]?.mode;
            if (authDaemonMode !== "native" && authDaemonMode !== "site") {
                return true;
            }

            return (
                resource.targets.filter((target) => target != null).length <= 1
            );
        },
        {
            path: ["targets"],
            error: "When protocol is 'ssh' and auth-daemon mode is 'native' or 'site', only one target/site is allowed"
        }
    )
    .refine(
        (resource) => {
            if (isTargetsOnlyResource(resource)) {
                return true;
            }

            // If protocol/mode is http, ssh, rdp, vnc, or inference, it must have a full-domain
            const effectiveProtocol = resource.mode ?? resource.protocol;
            if (
                effectiveProtocol !== undefined &&
                ["http", "ssh", "rdp", "vnc", "inference"].includes(
                    effectiveProtocol
                )
            ) {
                return (
                    resource["full-domain"] !== undefined &&
                    resource["full-domain"].length > 0
                );
            }
            return true;
        },
        {
            path: ["full-domain"],
            error: "When protocol is 'http', 'ssh', 'rdp', 'vnc', or 'inference', a 'full-domain' must be provided"
        }
    )
    .refine(
        (resource) => {
            if (
                isTargetsOnlyResource(resource) ||
                !getBlueprintResourceMtls(resource)?.enabled
            ) {
                return true;
            }

            return resourceModeSupportsMtls(resource.mode ?? resource.protocol);
        },
        {
            path: ["auth", "mtls"],
            error: "mTLS is only supported when mode is 'http', 'ssh', 'rdp', 'vnc' or 'inference'"
        }
    )
    .refine(
        (resource) => {
            if (
                isTargetsOnlyResource(resource) ||
                !getBlueprintResourceMtls(resource)?.enabled
            ) {
                return true;
            }

            return resource.ssl !== false;
        },
        {
            path: ["auth", "mtls"],
            error: "mTLS requires 'ssl' to be enabled"
        }
    )
    .refine(
        (resource) => {
            if (
                isTargetsOnlyResource(resource) ||
                !getBlueprintResourceMtls(resource)?.enabled
            ) {
                return true;
            }

            const caCertificates =
                getBlueprintResourceMtls(resource)?.["ca-certificates"];
            return (caCertificates?.length ?? 0) > 0;
        },
        {
            path: ["auth", "mtls", "ca-certificates"],
            error: "mTLS requires at least one entry in 'ca-certificates'"
        }
    )
    .refine(
        (resource) => {
            if (isTargetsOnlyResource(resource)) {
                return true;
            }

            const effectiveMode = resource.mode ?? resource.protocol;
            if (effectiveMode !== "inference") {
                return true;
            }

            return resource.targets.every((target) => target == null);
        },
        {
            path: ["targets"],
            error: "When mode is 'inference', 'targets' must not be provided"
        }
    )
    .refine(
        (resource) => {
            if (isTargetsOnlyResource(resource)) {
                return true;
            }

            const effectiveMode = resource.mode ?? resource.protocol;
            if (effectiveMode === "inference") {
                return true;
            }

            return (resource["ai-providers"]?.length ?? 0) === 0;
        },
        {
            path: ["ai-providers"],
            error: "'ai-providers' can only be set when mode is 'inference'"
        }
    )
    .refine(
        (resource) => {
            if (isTargetsOnlyResource(resource)) {
                return true;
            }

            const effectiveMode = resource.mode ?? resource.protocol;
            if (effectiveMode === "inference") {
                return true;
            }

            return resource["ai-translation"] !== true;
        },
        {
            path: ["ai-translation"],
            error: "'ai-translation' can only be enabled when mode is 'inference'"
        }
    )
    .refine(
        (resource) => {
            if (isTargetsOnlyResource(resource)) {
                return true;
            }

            // If protocol/mode is tcp or udp, it must have both proxy-port
            const effectiveProtocol2 = resource.mode ?? resource.protocol;
            if (effectiveProtocol2 === "tcp" || effectiveProtocol2 === "udp") {
                return resource["proxy-port"] !== undefined;
            }
            return true;
        },
        {
            path: ["proxy-port", "exit-node"],
            error: "When protocol is 'tcp' or 'udp', 'proxy-port' must be provided"
        }
    )
    .refine(
        (resource) => {
            // Skip validation for targets-only resources
            if (isTargetsOnlyResource(resource)) {
                return true;
            }

            // If protocol/mode is tcp or udp, it must not have auth
            const effectiveProtocol3 = resource.mode ?? resource.protocol;
            if (effectiveProtocol3 === "tcp" || effectiveProtocol3 === "udp") {
                return resource.auth === undefined;
            }
            return true;
        },
        {
            path: ["auth"],
            error: "When protocol is 'tcp' or 'udp', 'auth' must not be provided"
        }
    )
    .refine(
        (resource) => {
            // Skip validation for targets-only resources
            if (isTargetsOnlyResource(resource)) {
                return true;
            }
            // Skip validation if no rules are defined
            if (!resource.rules || resource.rules.length === 0) return true;

            const finalPriorities: number[] = [];
            let priorityCounter = 1;

            // Gather priorities, assigning auto-priorities where needed
            // following the logic from the backend implementation where
            // empty priorities are auto-assigned a value of 1 + index of rule
            for (const rule of resource.rules) {
                if (rule.priority !== undefined) {
                    finalPriorities.push(rule.priority);
                } else {
                    finalPriorities.push(priorityCounter);
                }
                priorityCounter++;
            }

            // Validate for duplicate priorities
            return finalPriorities.length === new Set(finalPriorities).size;
        },
        {
            path: ["rules"],
            message:
                "Rules have conflicting or invalid priorities (must be unique, including auto-assigned ones)"
        }
    )
    .refine(
        (resource) => {
            const fullDomain = resource["full-domain"];
            if (!fullDomain || !fullDomain.includes("*")) return true;

            // A wildcard full-domain must be of the form *.labels.basedomain
            // Extract the leftmost label(s) before the first non-wildcard segment.
            // e.g. "*.level1.example.com" → subdomain candidate is "*.level1"
            // We do this by finding the base domain: everything after the first
            // real (non-wildcard) dot-separated segment pair.
            //
            // Simple rule: split on ".", first token must be "*", rest must be
            // valid hostname labels, and there must be at least 2 remaining labels
            // (so the full domain has a real base domain).
            const parts = fullDomain.split(".");
            if (parts[0] !== "*") return false; // * must be the very first label
            if (parts.includes("*", 1)) return false; // no further wildcards
            if (parts.length < 3) return false; // need at least *.label.tld

            const labelRegex =
                /^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?$|^[a-zA-Z0-9]$/;
            return parts.slice(1).every((label) => labelRegex.test(label));
        },
        {
            path: ["full-domain"],
            message:
                'Wildcard full-domain must have "*" as the leftmost label only, followed by at least two valid hostname labels (e.g. "*.example.com" or "*.level1.example.com"). Patterns like "*example.com" or "level2.*.example.com" are not supported.'
        }
    )
    .refine(
        (resource) => {
            if (!resource["match-base-domain"]) return true;
            const effectiveMode = resource.mode ?? resource.protocol;
            return (
                effectiveMode === "http" &&
                !!resource["full-domain"]?.startsWith("*.")
            );
        },
        {
            path: ["match-base-domain"],
            message:
                "'match-base-domain' can only be set on 'http' resources with a wildcard 'full-domain'"
        }
    )
    .refine(
        (resource) => {
            const effectiveMode = resource.mode ?? resource.protocol;
            if (effectiveMode !== "tcp") {
                return (
                    resource["proxy-protocol"] === undefined &&
                    resource["proxy-protocol-version"] === undefined
                );
            }
            return true;
        },
        {
            path: ["proxy-protocol"],
            message:
                "'proxy-protocol' and 'proxy-protocol-version' can only be set when mode is 'tcp'"
        }
    )
    .transform((resource) => {
        // Normalize: prefer mode, fall back to protocol for backwards compatibility
        if (resource.mode === undefined && resource.protocol !== undefined) {
            resource.mode = resource.protocol;
        }
        return resource;
    });

export function isTargetsOnlyResource(resource: any): boolean {
    return Object.keys(resource).length === 1 && resource.targets;
}

export const PrivateResourceSchema = z
    .object({
        name: z.string().min(1).max(255),
        // "exit-node" is accepted as an alias for "gateway" (matches the UI naming)
        mode: z
            .enum([
                "host",
                "cidr",
                "http",
                "ssh",
                "inference",
                "gateway",
                "exit-node"
            ])
            .transform((mode) => (mode === "exit-node" ? "gateway" : mode)),
        site: z.string().optional(), // DEPRECATED IN FAVOR OF sites
        sites: z.array(z.string()).optional().default([]),
        // protocol: z.enum(["tcp", "udp"]).optional(),
        // proxyPort: z.int().positive().optional(),
        "destination-port": z.int().positive().optional(),
        destination: z.string().min(1).optional(),
        enabled: z.boolean().default(true),
        "tcp-ports": portRangeStringSchema.optional().default("*"),
        "udp-ports": portRangeStringSchema.optional().default("*"),
        "disable-icmp": z.boolean().optional().default(false),
        jit: z.boolean().optional().default(false),
        "full-domain": fullDomainSchema.optional(),
        ssl: z.boolean().optional(),
        scheme: z.enum(["http", "https"]).optional().nullable(),
        alias: z
            .string()
            .regex(
                /^(?:[a-zA-Z0-9*?](?:[a-zA-Z0-9*?-]{0,61}[a-zA-Z0-9*?])?\.)+[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/,
                "Alias must be a fully qualified domain name with optional wildcards (e.g., example.com, *.example.com, host-0?.example.internal)"
            )
            .optional(),
        "cidr-alias": z.cidrv4().optional(),
        roles: z
            .array(z.string())
            .optional()
            .default([])
            .refine((roles) => !roles.includes("Admin"), {
                error: "Admin role cannot be included in roles"
            }),
        users: z.array(z.string()).optional().default([]),
        machines: z.array(z.string()).optional().default([]),
        labels: z.array(z.string().min(1)).optional().default([]),
        "auth-daemon": AuthDaemonSchema.optional(),
        "ai-providers": z
            .array(AiProviderAttachmentSchema)
            .optional()
            .default([]),
        "ai-translation": z.boolean().optional(),
        "ai-budget": AiBudgetListSchemaWithDefault,
        "ai-guardrails": AiGuardrailsSchema.optional()
    })
    .refine(
        (data) => {
            // destination is optional only for ssh+native, inference, or gateway
            // (gateway always routes the whole subnet, so destination is ignored); required for everything else
            const isNativeSSH =
                data.mode === "ssh" &&
                (data["auth-daemon"] === undefined ||
                    data["auth-daemon"].mode === "native");
            if (
                data.mode !== "inference" &&
                data.mode !== "gateway" &&
                !isNativeSSH &&
                !data.destination
            ) {
                return false;
            }
            return true;
        },
        {
            path: ["destination"],
            message:
                "destination is required unless mode is 'ssh' with auth-daemon mode 'native', 'inference', or 'gateway'"
        }
    )
    .refine(
        (data) => {
            if (data.mode === "inference") {
                return true;
            }
            return (data["ai-providers"]?.length ?? 0) === 0;
        },
        {
            path: ["ai-providers"],
            error: "'ai-providers' can only be set when mode is 'inference'"
        }
    )
    .refine(
        (data) => {
            if (data.mode === "inference") {
                return true;
            }
            return data["ai-translation"] !== true;
        },
        {
            path: ["ai-translation"],
            error: "'ai-translation' can only be enabled when mode is 'inference'"
        }
    )
    .refine(
        (data) => {
            if (data.mode === "host") {
                if (!data.destination) return true; // caught by the destination-required refine
                // Check if it's a valid IP address using zod (v4 or v6)
                const isValidIP = z
                    .union([z.ipv4(), z.ipv6()])
                    .safeParse(data.destination).success;

                if (isValidIP) {
                    return true;
                }

                // Check if it's a valid domain (hostname pattern, TLD not required)
                const domainRegex =
                    /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
                const isValidDomain = domainRegex.test(data.destination);
                const isValidAlias = data.alias && domainRegex.test(data.alias);

                return isValidDomain && isValidAlias; // require the alias to be set in the case of domain
            }
            return true;
        },
        {
            message:
                "Destination must be a valid IP address or valid domain AND alias is required"
        }
    )
    .refine(
        (data) => {
            if (data.mode === "cidr") {
                if (!data.destination) return true; // caught by the destination-required refine
                // Check if it's a valid CIDR (v4 or v6)
                const isValidCIDR = z
                    .union([z.cidrv4(), z.cidrv6()])
                    .safeParse(data.destination).success;
                return isValidCIDR;
            }
            return true;
        },
        {
            message: "Destination must be a valid CIDR notation for cidr mode"
        }
    )
    .refine(
        (data) => {
            if (!data["cidr-alias"]) return true;
            if (data.mode !== "cidr") return false;
            return (
                checkCidrAliasForDestination(
                    data["cidr-alias"],
                    data.destination
                ) === null
            );
        },
        {
            path: ["cidr-alias"],
            message:
                "cidr-alias is only allowed in cidr mode and must be an IPv4 range the same size as the destination that does not overlap it"
        }
    )
    .refine(
        (data) => {
            if (data.mode !== "ssh") {
                return true;
            }

            const authDaemonMode = data["auth-daemon"]?.mode;
            if (authDaemonMode !== "native" && authDaemonMode !== "site") {
                return true;
            }

            const uniqueSites = new Set<string>();
            if (data.site) {
                uniqueSites.add(data.site);
            }
            for (const site of data.sites) {
                uniqueSites.add(site);
            }

            return uniqueSites.size <= 1;
        },
        {
            path: ["sites"],
            message:
                "When mode is 'ssh' and auth-daemon mode is 'native' or 'site', only one site/target is allowed"
        }
    )
    .transform((data) => {
        if (
            data.mode === "ssh" &&
            data.destination !== undefined &&
            data["destination-port"] === undefined
        ) {
            data["destination-port"] = 22;
        }
        return data;
    });

export const ResourcePolicyRuleSchema = RuleSchema;

export const ResourcePolicySchema = z
    .object({
        name: z.string().min(1).max(255),
        sso: z.boolean().optional().default(true),
        "auto-login-idp": z.int().positive().optional().nullable(),
        "sso-roles": z
            .array(z.string())
            .optional()
            .default([])
            .refine((roles) => !roles.includes("Admin"), {
                error: "Admin role cannot be included in sso-roles"
            }),
        "sso-users": z.array(z.string()).optional().default([]),
        password: z.string().min(4).max(100).optional().nullable(),
        pincode: PincodeSchema.optional().nullable(),
        "basic-auth": z
            .object({
                user: z.string().min(4).max(100),
                password: z.string().min(4).max(100),
                "extended-compatibility": z.boolean().default(true)
            })
            .optional()
            .nullable(),
        "email-whitelist-enabled": z.boolean().optional().default(false),
        "whitelist-users": z
            .array(
                z.email().or(
                    z.string().regex(/^\*@[\w.-]+\.[a-zA-Z]{2,}$/, {
                        error: "Invalid email address. Wildcard (*) must be the entire local part."
                    })
                )
            )
            .transform((v) => v.map((e) => e.toLowerCase()))
            .optional()
            .default([]),
        "apply-rules": z.boolean().optional().default(false),
        rules: z.array(ResourcePolicyRuleSchema).optional().default([]),
        mtls: MtlsSchema.optional()
    })
    .refine(
        (policy) => {
            const mtls = policy.mtls as BlueprintMtls | undefined;
            if (!mtls?.enabled) {
                return true;
            }
            return (mtls["ca-certificates"]?.length ?? 0) > 0;
        },
        {
            path: ["mtls", "ca-certificates"],
            error: "mTLS requires at least one entry in 'ca-certificates'"
        }
    );
export type ResourcePolicyData = z.infer<typeof ResourcePolicySchema>;

// Schema for the entire configuration object
export const ConfigSchema = z
    .object({
        "proxy-resources": z
            .record(z.string(), PublicResourceSchema)
            .prefault({}),
        "public-resources": z
            .record(z.string(), PublicResourceSchema)
            .prefault({}),
        "client-resources": z
            .record(z.string(), PrivateResourceSchema)
            .prefault({}),
        "private-resources": z
            .record(z.string(), PrivateResourceSchema)
            .prefault({}),
        "public-policies": z
            .record(z.string(), ResourcePolicySchema)
            .prefault({}),
        sites: z.record(z.string(), SiteSchema).prefault({})
    })
    .transform((data) => {
        // Merge public-resources into proxy-resources
        if (data["public-resources"]) {
            data["proxy-resources"] = {
                ...data["proxy-resources"],
                ...data["public-resources"]
            };
            delete (data as any)["public-resources"];
        }

        // Merge private-resources into client-resources
        if (data["private-resources"]) {
            data["client-resources"] = {
                ...data["client-resources"],
                ...data["private-resources"]
            };
            delete (data as any)["private-resources"];
        }

        return data as {
            "proxy-resources": Record<
                string,
                z.infer<typeof PublicResourceSchema>
            >;
            "client-resources": Record<
                string,
                z.infer<typeof PrivateResourceSchema>
            >;
            "public-policies": Record<
                string,
                z.infer<typeof ResourcePolicySchema>
            >;
            sites: Record<string, z.infer<typeof SiteSchema>>;
        };
    })
    .superRefine((config, ctx) => {
        // Enforce the full-domain uniqueness across resources in the same stack
        const fullDomainMap = new Map<string, string[]>();

        Object.entries(config["proxy-resources"]).forEach(
            ([resourceKey, resource]) => {
                const fullDomain = resource["full-domain"];
                if (fullDomain) {
                    // Only process if full-domain is defined
                    if (!fullDomainMap.has(fullDomain)) {
                        fullDomainMap.set(fullDomain, []);
                    }
                    fullDomainMap.get(fullDomain)!.push(resourceKey);
                }
            }
        );

        const fullDomainDuplicates = Array.from(fullDomainMap.entries())
            .filter(([_, resourceKeys]) => resourceKeys.length > 1)
            .map(
                ([fullDomain, resourceKeys]) =>
                    `'${fullDomain}' used by resources: ${resourceKeys.join(", ")}`
            )
            .join("; ");

        if (fullDomainDuplicates.length !== 0) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["proxy-resources"],
                message: `Duplicate 'full-domain' values found: ${fullDomainDuplicates}`
            });
        }

        // Enforce the full-domain uniqueness across client-resources in the same stack
        const clientFullDomainMap = new Map<string, string[]>();

        Object.entries(config["client-resources"]).forEach(
            ([resourceKey, resource]) => {
                const fullDomain = resource["full-domain"];
                if (fullDomain) {
                    if (!clientFullDomainMap.has(fullDomain)) {
                        clientFullDomainMap.set(fullDomain, []);
                    }
                    clientFullDomainMap.get(fullDomain)!.push(resourceKey);
                }
            }
        );

        const clientFullDomainDuplicates = Array.from(
            clientFullDomainMap.entries()
        )
            .filter(([_, resourceKeys]) => resourceKeys.length > 1)
            .map(
                ([fullDomain, resourceKeys]) =>
                    `'${fullDomain}' used by resources: ${resourceKeys.join(", ")}`
            )
            .join("; ");

        if (clientFullDomainDuplicates.length !== 0) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["client-resources"],
                message: `Duplicate 'full-domain' values found: ${clientFullDomainDuplicates}`
            });
        }

        // Enforce proxy-port uniqueness within proxy-resources per protocol
        const protocolPortMap = new Map<string, string[]>();

        Object.entries(config["proxy-resources"]).forEach(
            ([resourceKey, resource]) => {
                const proxyPort = resource["proxy-port"];
                const protocol = resource.protocol;
                if (proxyPort !== undefined && protocol !== undefined) {
                    const key = `${protocol}:${proxyPort}`;
                    if (!protocolPortMap.has(key)) {
                        protocolPortMap.set(key, []);
                    }
                    protocolPortMap.get(key)!.push(resourceKey);
                }
            }
        );

        const portDuplicates = Array.from(protocolPortMap.entries())
            .filter(([_, resourceKeys]) => resourceKeys.length > 1)
            .map(([protocolPort, resourceKeys]) => {
                const [protocol, port] = protocolPort.split(":");
                return `${protocol.toUpperCase()} port ${port} used by proxy-resources: ${resourceKeys.join(", ")}`;
            })
            .join("; ");

        if (portDuplicates.length !== 0) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["proxy-resources"],
                message: `Duplicate 'proxy-port' values found in proxy-resources: ${portDuplicates}`
            });
        }

        // Enforce alias uniqueness within client-resources
        const aliasMap = new Map<string, string[]>();

        Object.entries(config["client-resources"]).forEach(
            ([resourceKey, resource]) => {
                const alias = resource.alias;
                if (alias !== undefined) {
                    if (!aliasMap.has(alias)) {
                        aliasMap.set(alias, []);
                    }
                    aliasMap.get(alias)!.push(resourceKey);
                }
            }
        );

        const aliasDuplicates = Array.from(aliasMap.entries())
            .filter(([_, resourceKeys]) => resourceKeys.length > 1)
            .map(
                ([alias, resourceKeys]) =>
                    `alias '${alias}' used by client-resources: ${resourceKeys.join(", ")}`
            )
            .join("; ");

        if (aliasDuplicates.length !== 0) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["client-resources"],
                message: `Duplicate 'alias' values found in client-resources: ${aliasDuplicates}`
            });
        }
    });

// Type inference from the schema
export type Site = z.infer<typeof SiteSchema>;
export type Target = z.infer<typeof TargetSchema>;
export type Resource = z.infer<typeof PublicResourceSchema>;
export type Config = z.infer<typeof ConfigSchema>;
export type BlueprintResourcePolicy = z.infer<typeof ResourcePolicySchema>;
export type BlueprintAiBudget = z.infer<typeof AiBudgetSchema>;
export type BlueprintAiGuardrails = z.infer<typeof AiGuardrailsSchema>;
