import { stringify as stringifyYaml } from "yaml";
import { and, asc, eq, isNull, not, or } from "drizzle-orm";
import { toBlueprintAiGuardrails } from "./aiGuardrails";
import {
    aiBudgets,
    aiGuardrails,
    aiModels,
    clients,
    clientSiteResources,
    db,
    labels,
    resourceAiModels,
    resourceHeaderAuth,
    resourceLabels,
    resourcePassword,
    resourcePincode,
    resourcePolicies,
    resourceRules,
    resourceUpstreamCa,
    resources,
    resourceWhitelist,
    roles,
    roleResources,
    roleSiteResources,
    siteNetworks,
    siteResourceAiModels,
    siteResourceLabels,
    siteResources,
    sites,
    targetHealthCheck,
    targets,
    userResources,
    userSiteResources,
    users
} from "@server/db";
import { queryResourcePolicy } from "@server/routers/policy/getResourcePolicy";
import { getMtlsCertificatePems, type MtlsOwner } from "@server/lib/mtls";
import {
    listPublicResourceAiProviders,
    listSiteResourceAiProviders
} from "@server/lib/aiInferenceResource";

const HTTP_LIKE_PUBLIC_MODES = ["http", "ssh", "rdp", "vnc", "inference"];

function reverseRuleAction(action: string): "allow" | "deny" | "pass" {
    if (action === "ACCEPT") return "allow";
    if (action === "PASS") return "pass";
    return "deny";
}

function reverseRuleMatch(match: string): string {
    return match.toLowerCase();
}

function stripUndefined<T extends Record<string, any>>(obj: T): T {
    for (const key of Object.keys(obj)) {
        if (obj[key] === undefined) {
            delete obj[key];
        }
    }
    return obj;
}

function buildHealthcheck(row: {
    hcHostname: string | null;
    hcPort: number | null;
    hcEnabled: boolean | null;
    hcPath: string | null;
    hcScheme: string | null;
    hcMode: string | null;
    hcInterval: number | null;
    hcUnhealthyInterval: number | null;
    hcTimeout: number | null;
    hcHeaders: string | null;
    hcFollowRedirects: boolean | null;
    hcMethod: string | null;
    hcStatus: number | null;
    hcHealthyThreshold: number | null;
    hcUnhealthyThreshold: number | null;
}) {
    if (!row.hcHostname) {
        return undefined;
    }

    let headers: { name: string; value: string }[] | undefined;
    if (row.hcHeaders) {
        try {
            headers = JSON.parse(row.hcHeaders);
        } catch {
            headers = undefined;
        }
    }

    return stripUndefined({
        hostname: row.hcHostname,
        port: row.hcPort ?? undefined,
        enabled: row.hcEnabled ?? undefined,
        path: row.hcPath ?? undefined,
        scheme: row.hcScheme ?? undefined,
        mode: row.hcMode ?? undefined,
        interval: row.hcInterval ?? undefined,
        "unhealthy-interval": row.hcUnhealthyInterval ?? undefined,
        timeout: row.hcTimeout ?? undefined,
        headers,
        "follow-redirects": row.hcFollowRedirects ?? undefined,
        method: row.hcMethod ?? undefined,
        status: row.hcStatus ?? undefined,
        "healthy-threshold": row.hcHealthyThreshold ?? undefined,
        "unhealthy-threshold": row.hcUnhealthyThreshold ?? undefined
    });
}

async function buildMtlsConfig(owner: MtlsOwner, enabled: boolean) {
    const caCertificates = await getMtlsCertificatePems(owner);
    if (!enabled && caCertificates.length === 0) {
        return undefined;
    }
    return stripUndefined({
        enabled,
        "ca-certificates": caCertificates.length ? caCertificates : undefined
    });
}

async function buildPublicAuthAndRules(resource: {
    resourceId: number;
    resourcePolicyId: number | null;
    defaultResourcePolicyId: number | null;
    sso: boolean | null;
    skipToIdpId: number | null;
    mtlsEnabled: boolean;
}): Promise<{
    policy: string | undefined;
    auth: Record<string, any> | undefined;
    rules: Record<string, any>[];
    notes: string[];
}> {
    const notes: string[] = [];

    if (resource.resourcePolicyId) {
        // Shared policy attached: the policy's own auth config lives on the
        // policy entity itself (edited separately). The resource only carries
        // its own overrides in the legacy resource-level tables.
        const [policyRow] = await db
            .select({ niceId: resourcePolicies.niceId })
            .from(resourcePolicies)
            .where(
                eq(resourcePolicies.resourcePolicyId, resource.resourcePolicyId)
            )
            .limit(1);

        const [
            roleRows,
            userRows,
            whitelistRows,
            ruleRows,
            passwordRow,
            pincodeRow,
            headerAuthRow
        ] = await Promise.all([
            db
                .select({ name: roles.name })
                .from(roleResources)
                .innerJoin(
                    roles,
                    and(
                        eq(roleResources.roleId, roles.roleId),
                        or(isNull(roles.isAdmin), not(roles.isAdmin))
                    )
                )
                .where(eq(roleResources.resourceId, resource.resourceId)),
            db
                .select({ username: users.username })
                .from(userResources)
                .innerJoin(users, eq(userResources.userId, users.userId))
                .where(eq(userResources.resourceId, resource.resourceId)),
            db
                .select({ email: resourceWhitelist.email })
                .from(resourceWhitelist)
                .where(eq(resourceWhitelist.resourceId, resource.resourceId)),
            db
                .select({
                    enabled: resourceRules.enabled,
                    priority: resourceRules.priority,
                    action: resourceRules.action,
                    match: resourceRules.match,
                    value: resourceRules.value
                })
                .from(resourceRules)
                .where(eq(resourceRules.resourceId, resource.resourceId)),
            db
                .select({ passwordId: resourcePassword.passwordId })
                .from(resourcePassword)
                .where(eq(resourcePassword.resourceId, resource.resourceId))
                .limit(1),
            db
                .select({ pincodeId: resourcePincode.pincodeId })
                .from(resourcePincode)
                .where(eq(resourcePincode.resourceId, resource.resourceId))
                .limit(1),
            db
                .select({ headerAuthId: resourceHeaderAuth.headerAuthId })
                .from(resourceHeaderAuth)
                .where(eq(resourceHeaderAuth.resourceId, resource.resourceId))
                .limit(1)
        ]);

        if (passwordRow.length > 0) {
            notes.push(
                "A password is configured on this resource. Passwords cannot be exported for security reasons; re-set it after applying this blueprint."
            );
        }
        if (pincodeRow.length > 0) {
            notes.push(
                "A pincode is configured on this resource. Pincodes cannot be exported for security reasons; re-set it after applying this blueprint."
            );
        }
        if (headerAuthRow.length > 0) {
            notes.push(
                "Basic auth is configured on this resource. Basic auth credentials cannot be exported for security reasons; re-set it after applying this blueprint."
            );
        }

        const auth = stripUndefined({
            "sso-enabled": resource.sso ?? undefined,
            "sso-roles": roleRows.length
                ? roleRows.map((r) => r.name)
                : undefined,
            "sso-users": userRows.length
                ? userRows.map((u) => u.username)
                : undefined,
            "whitelist-users": whitelistRows.length
                ? whitelistRows.map((w) => w.email)
                : undefined,
            "auto-login-idp": resource.skipToIdpId ?? undefined,
            mtls: await buildMtlsConfig(
                { type: "resource", resourceId: resource.resourceId },
                resource.mtlsEnabled
            )
        });

        return {
            policy: policyRow?.niceId,
            auth: Object.keys(auth).length > 0 ? auth : undefined,
            rules: ruleRows.map((r) =>
                stripUndefined({
                    action: reverseRuleAction(r.action),
                    match: reverseRuleMatch(r.match),
                    value: r.value,
                    priority: r.priority,
                    enabled: r.enabled
                })
            ),
            notes
        };
    }

    if (!resource.defaultResourcePolicyId) {
        return { policy: undefined, auth: undefined, rules: [], notes };
    }

    // Inline policy: the resource's own default (non-shared) policy carries
    // all of its auth config.
    const policy = await queryResourcePolicy({
        resourcePolicyId: resource.defaultResourcePolicyId
    });

    if (!policy) {
        return { policy: undefined, auth: undefined, rules: [], notes };
    }

    if (policy.passwordId) {
        notes.push(
            "A password is configured on this resource. Passwords cannot be exported for security reasons; re-set it after applying this blueprint."
        );
    }
    if (policy.pincodeId) {
        notes.push(
            "A pincode is configured on this resource. Pincodes cannot be exported for security reasons; re-set it after applying this blueprint."
        );
    }
    if (policy.headerAuth?.id) {
        notes.push(
            "Basic auth is configured on this resource. Basic auth credentials cannot be exported for security reasons; re-set it after applying this blueprint."
        );
    }

    const auth = stripUndefined({
        "sso-enabled": policy.sso ?? undefined,
        "sso-roles": policy.roles.length
            ? policy.roles.map((r) => r.name)
            : undefined,
        "sso-users": policy.users.length
            ? policy.users.map((u) => u.username)
            : undefined,
        "whitelist-users": policy.emailWhiteList.length
            ? policy.emailWhiteList.map((w) => w.email)
            : undefined,
        "auto-login-idp": policy.idpId ?? undefined,
        mtls: await buildMtlsConfig(
            { type: "policy", resourcePolicyId: policy.resourcePolicyId },
            policy.mtlsEnabled
        )
    });

    return {
        policy: undefined,
        auth: Object.keys(auth).length > 0 ? auth : undefined,
        rules: policy.rules.map((r) =>
            stripUndefined({
                action: reverseRuleAction(r.action),
                match: reverseRuleMatch(r.match),
                value: r.value,
                priority: r.priority,
                enabled: r.enabled
            })
        ),
        notes
    };
}

async function buildAiProvidersAndBudget(
    input:
        | { scope: "public"; resourceId: number }
        | { scope: "site"; siteResourceId: number }
) {
    const providers =
        input.scope === "public"
            ? await listPublicResourceAiProviders(input.resourceId)
            : await listSiteResourceAiProviders(input.siteResourceId);

    const aiProvidersConfig = await Promise.all(
        providers.map(async (p) => {
            const entry: Record<string, any> = {
                provider: p.niceId,
                "access-mode": p.accessMode,
                enabled: p.enabled
            };

            if (p.accessMode === "select") {
                const modelRows =
                    input.scope === "public"
                        ? await db
                              .select({ modelKey: aiModels.modelKey })
                              .from(resourceAiModels)
                              .innerJoin(
                                  aiModels,
                                  eq(resourceAiModels.modelId, aiModels.modelId)
                              )
                              .where(
                                  and(
                                      eq(
                                          resourceAiModels.resourceId,
                                          input.resourceId
                                      ),
                                      eq(aiModels.providerId, p.providerId)
                                  )
                              )
                        : await db
                              .select({ modelKey: aiModels.modelKey })
                              .from(siteResourceAiModels)
                              .innerJoin(
                                  aiModels,
                                  eq(
                                      siteResourceAiModels.modelId,
                                      aiModels.modelId
                                  )
                              )
                              .where(
                                  and(
                                      eq(
                                          siteResourceAiModels.siteResourceId,
                                          input.siteResourceId
                                      ),
                                      eq(aiModels.providerId, p.providerId)
                                  )
                              );

                if (modelRows.length > 0) {
                    entry.models = modelRows.map((m) => m.modelKey);
                }
            }

            return entry;
        })
    );

    const budgetRows = await db
        .select()
        .from(aiBudgets)
        .where(
            input.scope === "public"
                ? eq(aiBudgets.resourceId, input.resourceId)
                : eq(aiBudgets.siteResourceId, input.siteResourceId)
        );

    const aiBudgetConfig = budgetRows.map((b) => ({
        amount: b.amount,
        unit: b.unit,
        period: b.period,
        enabled: b.enabled
    }));

    const [guardrailRow] = await db
        .select()
        .from(aiGuardrails)
        .where(
            input.scope === "public"
                ? eq(aiGuardrails.resourceId, input.resourceId)
                : eq(aiGuardrails.siteResourceId, input.siteResourceId)
        )
        .limit(1);
    const aiGuardrailsConfig = guardrailRow
        ? toBlueprintAiGuardrails(guardrailRow)
        : undefined;

    return { aiProvidersConfig, aiBudgetConfig, aiGuardrailsConfig };
}

export async function buildPublicResourceBlueprintConfig(
    resourceId: number
): Promise<{
    niceId: string;
    config: Record<string, any>;
    notes: string[];
}> {
    const [resource] = await db
        .select()
        .from(resources)
        .where(eq(resources.resourceId, resourceId))
        .limit(1);

    if (!resource) {
        throw new Error(`Resource ${resourceId} not found`);
    }

    const mode = resource.mode;
    const isHttpLike = HTTP_LIKE_PUBLIC_MODES.includes(mode);
    const isInference = mode === "inference";

    const resourceConfig: Record<string, any> = {
        name: resource.name,
        mode,
        enabled: resource.enabled
    };

    if (isHttpLike) {
        if (resource.fullDomain) {
            resourceConfig["full-domain"] = resource.fullDomain;
        }
        if (resource.matchBaseDomain) {
            resourceConfig["match-base-domain"] = true;
        }
        resourceConfig.ssl = resource.ssl;
    } else {
        if (resource.proxyPort) {
            resourceConfig["proxy-port"] = resource.proxyPort;
        }
        if (mode === "tcp") {
            resourceConfig["proxy-protocol"] = resource.proxyProtocol;
            resourceConfig["proxy-protocol-version"] =
                resource.proxyProtocolVersion ?? undefined;
        }
    }

    if (resource.setHostHeader) {
        resourceConfig["host-header"] = resource.setHostHeader;
    }
    if (resource.tlsServerName) {
        resourceConfig["tls-server-name"] = resource.tlsServerName;
    }
    if (resource.verifyUpstreamTls) {
        resourceConfig["verify-upstream-tls"] = true;
    if (resource.requestLogging === false) {
        resourceConfig["request-logging"] = false;
    }
    if (
        resource.loadBalancingStrategy &&
        resource.loadBalancingStrategy !== "wrr"
    ) {
        resourceConfig["load-balancing-strategy"] =
            resource.loadBalancingStrategy;
    }
    if (resource.requestHeaders) {
        try {
            resourceConfig["request-headers"] = JSON.parse(
                resource.requestHeaders
            );
        } catch {
            // ignore malformed stored headers
        }
    }
    if (resource.responseHeaders) {
        try {
            resourceConfig["response-headers"] = JSON.parse(
                resource.responseHeaders
            );
        } catch {
            // ignore malformed stored headers
        }
    }

    if (mode === "ssh") {
        resourceConfig["auth-daemon"] = stripUndefined({
            pam: resource.pamMode ?? undefined,
            mode: resource.authDaemonMode ?? undefined,
            port: resource.authDaemonPort ?? undefined
        });
    }

    if (resource.maintenanceModeEnabled) {
        resourceConfig.maintenance = stripUndefined({
            enabled: resource.maintenanceModeEnabled,
            type: resource.maintenanceModeType ?? undefined,
            title: resource.maintenanceTitle ?? undefined,
            message: resource.maintenanceMessage ?? undefined,
            "estimated-time": resource.maintenanceEstimatedTime ?? undefined
        });
    }

    // Labels
    const labelRows = await db
        .select({ name: labels.name })
        .from(resourceLabels)
        .innerJoin(labels, eq(resourceLabels.labelId, labels.labelId))
        .where(eq(resourceLabels.resourceId, resourceId));
    if (labelRows.length > 0) {
        resourceConfig.labels = labelRows.map((l) => l.name);
    }

    // Auth / rules / shared policy
    const { policy, auth, rules, notes } = await buildPublicAuthAndRules(
        resource
    );

    if (mode === "http") {
        const [upstreamCa] = await db
            .select({ resourceId: resourceUpstreamCa.resourceId })
            .from(resourceUpstreamCa)
            .where(eq(resourceUpstreamCa.resourceId, resourceId))
            .limit(1);

        if (upstreamCa) {
            notes.push(
                "A custom upstream root CA is configured on this resource. " +
                    "CA certificates are not included in blueprints; " +
                    "upload the CA again after applying this blueprint."
            );
        }
    }
    const { policy, auth, rules, notes } =
        await buildPublicAuthAndRules(resource);
    if (policy) {
        resourceConfig.policy = policy;
    }
    if (auth) {
        resourceConfig.auth = auth;
    }
    if (rules.length > 0) {
        resourceConfig.rules = rules;
    }

    // Targets (all modes except inference use targets)
    if (!isInference) {
        const targetRows = await db
            .select({
                name: targets.name,
                ip: targets.ip,
                method: targets.method,
                port: targets.port,
                enabled: targets.enabled,
                internalPort: targets.internalPort,
                path: targets.path,
                pathMatchType: targets.pathMatchType,
                rewritePath: targets.rewritePath,
                rewritePathType: targets.rewritePathType,
                priority: targets.priority,
                siteNiceId: sites.niceId,
                hcEnabled: targetHealthCheck.hcEnabled,
                hcPath: targetHealthCheck.hcPath,
                hcScheme: targetHealthCheck.hcScheme,
                hcMode: targetHealthCheck.hcMode,
                hcHostname: targetHealthCheck.hcHostname,
                hcPort: targetHealthCheck.hcPort,
                hcInterval: targetHealthCheck.hcInterval,
                hcUnhealthyInterval: targetHealthCheck.hcUnhealthyInterval,
                hcTimeout: targetHealthCheck.hcTimeout,
                hcHeaders: targetHealthCheck.hcHeaders,
                hcFollowRedirects: targetHealthCheck.hcFollowRedirects,
                hcMethod: targetHealthCheck.hcMethod,
                hcStatus: targetHealthCheck.hcStatus,
                hcHealthyThreshold: targetHealthCheck.hcHealthyThreshold,
                hcUnhealthyThreshold: targetHealthCheck.hcUnhealthyThreshold
            })
            .from(targets)
            .leftJoin(sites, eq(sites.siteId, targets.siteId))
            .leftJoin(
                targetHealthCheck,
                eq(targetHealthCheck.targetId, targets.targetId)
            )
            .where(eq(targets.resourceId, resourceId))
            .orderBy(asc(targets.targetId));

        resourceConfig.targets = targetRows.map((row) =>
            stripUndefined({
                name: row.name ?? undefined,
                site: row.siteNiceId ?? undefined,
                method: mode === "http" ? (row.method ?? undefined) : undefined,
                hostname: row.ip,
                port: row.port,
                enabled: row.enabled,
                "internal-port": row.internalPort ?? undefined,
                path: row.path ?? undefined,
                "path-match": row.pathMatchType ?? undefined,
                "rewrite-path": row.rewritePath ?? undefined,
                "rewrite-match": row.rewritePathType ?? undefined,
                priority: row.priority,
                healthcheck: buildHealthcheck(row)
            })
        );
    } else {
        const { aiProvidersConfig, aiBudgetConfig, aiGuardrailsConfig } =
            await buildAiProvidersAndBudget({ scope: "public", resourceId });
        resourceConfig["ai-providers"] = aiProvidersConfig;
        if (resource.allowAiTranslation) {
            resourceConfig["ai-translation"] = true;
        }
        if (aiBudgetConfig.length > 0) {
            resourceConfig["ai-budget"] = aiBudgetConfig;
        }
        if (aiGuardrailsConfig) {
            resourceConfig["ai-guardrails"] = aiGuardrailsConfig;
        }
    }

    return { niceId: resource.niceId, config: resourceConfig, notes };
}

export function formatBlueprintNotes(notes: string[]): string {
    return notes.length > 0
        ? notes.map((n) => `# ${n}`).join("\n") + "\n\n"
        : "";
}

export async function generatePublicResourceBlueprintYaml(
    resourceId: number
): Promise<{ niceId: string; contents: string }> {
    const { niceId, config, notes } =
        await buildPublicResourceBlueprintConfig(resourceId);

    return {
        niceId,
        contents:
            formatBlueprintNotes(notes) +
            stringifyYaml({ "proxy-resources": { [niceId]: config } })
    };
}

export async function buildPrivateResourceBlueprintConfig(
    siteResourceId: number
): Promise<{ niceId: string; config: Record<string, any> }> {
    const [siteResource] = await db
        .select()
        .from(siteResources)
        .where(eq(siteResources.siteResourceId, siteResourceId))
        .limit(1);

    if (!siteResource) {
        throw new Error(`Site resource ${siteResourceId} not found`);
    }

    const mode = siteResource.mode;
    const isInference = mode === "inference";
    const isHttpLike = mode === "http" || isInference;

    const resourceConfig: Record<string, any> = {
        name: siteResource.name,
        mode,
        enabled: siteResource.enabled
    };

    if (!isInference && siteResource.networkId) {
        const siteRows = await db
            .select({ niceId: sites.niceId })
            .from(siteNetworks)
            .innerJoin(sites, eq(siteNetworks.siteId, sites.siteId))
            .where(eq(siteNetworks.networkId, siteResource.networkId));
        if (siteRows.length > 0) {
            resourceConfig.sites = siteRows.map((s) => s.niceId);
        }
    }

    if (siteResource.destination) {
        resourceConfig.destination = siteResource.destination;
    }
    if (siteResource.destinationPort) {
        resourceConfig["destination-port"] = siteResource.destinationPort;
    }

    if (!isHttpLike) {
        resourceConfig["tcp-ports"] = siteResource.tcpPortRangeString;
        resourceConfig["udp-ports"] = siteResource.udpPortRangeString;
        resourceConfig["disable-icmp"] = siteResource.disableIcmp;
    }

    if (isHttpLike) {
        if (siteResource.fullDomain) {
            resourceConfig["full-domain"] = siteResource.fullDomain;
        }
        resourceConfig.ssl = siteResource.ssl;
        if (siteResource.scheme) {
            resourceConfig.scheme = siteResource.scheme;
        }
    }

    if (siteResource.alias) {
        resourceConfig.alias = siteResource.alias;
    }

    if (siteResource.jit) {
        resourceConfig.jit = true;
    }

    if (mode === "cidr" && siteResource.cidrAlias) {
        resourceConfig["cidr-alias"] = siteResource.cidrAlias;
    }

    if (mode === "ssh") {
        resourceConfig["auth-daemon"] = stripUndefined({
            pam: siteResource.pamMode ?? undefined,
            mode: siteResource.authDaemonMode ?? undefined,
            port: siteResource.authDaemonPort ?? undefined
        });
    }

    const [roleRows, userRows, clientRows, labelRows] = await Promise.all([
        db
            .select({ name: roles.name })
            .from(roleSiteResources)
            .innerJoin(
                roles,
                and(
                    eq(roleSiteResources.roleId, roles.roleId),
                    or(isNull(roles.isAdmin), not(roles.isAdmin))
                )
            )
            .where(eq(roleSiteResources.siteResourceId, siteResourceId)),
        db
            .select({ username: users.username })
            .from(userSiteResources)
            .innerJoin(users, eq(userSiteResources.userId, users.userId))
            .where(eq(userSiteResources.siteResourceId, siteResourceId)),
        db
            .select({ niceId: clients.niceId })
            .from(clientSiteResources)
            .innerJoin(
                clients,
                eq(clientSiteResources.clientId, clients.clientId)
            )
            .where(eq(clientSiteResources.siteResourceId, siteResourceId)),
        db
            .select({ name: labels.name })
            .from(siteResourceLabels)
            .innerJoin(labels, eq(siteResourceLabels.labelId, labels.labelId))
            .where(eq(siteResourceLabels.siteResourceId, siteResourceId))
    ]);

    if (roleRows.length > 0) {
        resourceConfig.roles = roleRows.map((r) => r.name);
    }
    if (userRows.length > 0) {
        resourceConfig.users = userRows.map((u) => u.username);
    }
    if (clientRows.length > 0) {
        resourceConfig.machines = clientRows.map((c) => c.niceId);
    }
    if (labelRows.length > 0) {
        resourceConfig.labels = labelRows.map((l) => l.name);
    }

    if (isInference) {
        const { aiProvidersConfig, aiBudgetConfig, aiGuardrailsConfig } =
            await buildAiProvidersAndBudget({ scope: "site", siteResourceId });
        resourceConfig["ai-providers"] = aiProvidersConfig;
        if (siteResource.allowAiTranslation) {
            resourceConfig["ai-translation"] = true;
        }
        if (aiBudgetConfig.length > 0) {
            resourceConfig["ai-budget"] = aiBudgetConfig;
        }
        if (aiGuardrailsConfig) {
            resourceConfig["ai-guardrails"] = aiGuardrailsConfig;
        }
    }

    return { niceId: siteResource.niceId, config: resourceConfig };
}

export async function generatePrivateResourceBlueprintYaml(
    siteResourceId: number
): Promise<{ niceId: string; contents: string }> {
    const { niceId, config } =
        await buildPrivateResourceBlueprintConfig(siteResourceId);

    return {
        niceId,
        contents: stringifyYaml({ "client-resources": { [niceId]: config } })
    };
}

export async function generateSiteBlueprintYaml(
    siteId: number
): Promise<{ niceId: string; contents: string }> {
    const [site] = await db
        .select({ niceId: sites.niceId })
        .from(sites)
        .where(eq(sites.siteId, siteId))
        .limit(1);

    if (!site) {
        throw new Error(`Site ${siteId} not found`);
    }

    const [publicRows, privateRows] = await Promise.all([
        db
            .selectDistinct({ resourceId: resources.resourceId })
            .from(targets)
            .innerJoin(resources, eq(targets.resourceId, resources.resourceId))
            .where(eq(targets.siteId, siteId))
            .orderBy(asc(resources.resourceId)),
        db
            .selectDistinct({ siteResourceId: siteResources.siteResourceId })
            .from(siteNetworks)
            .innerJoin(
                siteResources,
                eq(siteNetworks.networkId, siteResources.networkId)
            )
            .where(eq(siteNetworks.siteId, siteId))
            .orderBy(asc(siteResources.siteResourceId))
    ]);

    const publicResources: Record<string, any> = {};
    const notes: string[] = [];
    for (const { resourceId } of publicRows) {
        const built = await buildPublicResourceBlueprintConfig(resourceId);
        publicResources[built.niceId] = built.config;
        notes.push(...built.notes.map((n) => `${built.niceId}: ${n}`));
    }

    const privateResources: Record<string, any> = {};
    for (const { siteResourceId } of privateRows) {
        const built = await buildPrivateResourceBlueprintConfig(siteResourceId);
        privateResources[built.niceId] = built.config;
    }

    const blueprint: Record<string, any> = {};
    if (publicRows.length > 0) {
        blueprint["proxy-resources"] = publicResources;
    }
    if (privateRows.length > 0) {
        blueprint["client-resources"] = privateResources;
    }

    return {
        niceId: site.niceId,
        contents:
            formatBlueprintNotes(notes) +
            (Object.keys(blueprint).length > 0
                ? stringifyYaml(blueprint)
                : "# This site has no resources to export.\n")
    };
}
