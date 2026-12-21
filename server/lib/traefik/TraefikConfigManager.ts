import * as fs from "fs";
import * as path from "path";
import { createHash } from "crypto";
import config from "@server/lib/config";
import logger from "@server/logger";
import * as yaml from "js-yaml";
import axios from "axios";
import { db, exitNodes } from "@server/db";
import { eq } from "drizzle-orm";
import {
    getCurrentExitNodeId,
    hasExitNodeCheckedIn
} from "@server/lib/exitNodes";
import { getParkedCertDomains, getTraefikConfig } from "#dynamic/lib/traefik";
import {
    getValidCertificateInfoForDomains,
    getValidCertificatesForDomains
} from "@server/lib/certificates";
import { sendToExitNode } from "#dynamic/lib/exitNodes";
import { build } from "@server/build";
import license from "#dynamic/license/license";
import { domainsFromHostRule } from "./rule";
import { isDomainCoveredByWildcard } from "./wildcardCoverage";
import {
    isRouterConfigFile,
    routerConfigChunkPath,
    splitRouterConfig
} from "./routerConfigChunks";
import {
    certificateDirForDomain,
    certificateDirsInUse,
    CERT_CLEANUP_GRACE_CYCLES,
    CERT_CLEANUP_GRACE_MS,
    isCleanupGraceOver,
    isLocalCertificateExpired,
    type PendingDeletion
} from "./certCleanup";
import {
    subscribeTraefikConfigUpdates,
    unsubscribeTraefikConfigUpdates,
    type TraefikConfigUpdateChannel
} from "#dynamic/lib/traefik/configUpdateTransport";
import { getErrorPagesUrl } from "@server/lib/traefik/errorPages";

// Flat files in the certificates dir; the per-domain directory scan and
// cleanup only look at directories, so these don't collide with them.
const MTLS_CA_FILE_PREFIX = "mtls-ca-";

// Wait a moment after an update signal before pulling the config, so a burst
// of changes (e.g. a blueprint apply) collapses into one reload and the
// write has time to reach any read replica the config query hits.
const UPDATE_SIGNAL_DEBOUNCE_MS = 500;

// How often a certificate close to expiry is checked for a renewed one. The
// certificate services renew well ahead of expiry, so this is plenty.
const RENEWAL_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export class TraefikConfigManager {
    private intervalId: NodeJS.Timeout | null = null;
    private isRunning = false;
    private activeDomains = new Set<string>();
    private timeoutId: NodeJS.Timeout | null = null;
    private lastCertificateFetch: Date | null = null;
    private lastKnownDomains = new Set<string>();
    private pendingDeletion = new Map<string, PendingDeletion>(); // certificate dir -> when it went unused
    // expiring wildcard certificate -> when it was last checked for a renewal
    private wildcardRenewalCheckedAt = new Map<string, number>();
    private lastLocalCertificateState = new Map<
        string,
        {
            exists: boolean;
            lastModified: number | null;
            expiresAt: number | null;
            wildcard: boolean | null;
        }
    >();

    // An update signal or poll that arrives while a cycle is running
    // joins it; a signal also forces one more cycle afterwards, since the
    // running one may have read the config before the change was written.
    private cycleInFlight: Promise<void> | null = null;
    private rerunRequested = false;
    private updateSignalTimer: NodeJS.Timeout | null = null;
    // Set by an update signal: the next cycle reads the not yet routed
    // domains from the database instead of the minute-long regional cache,
    // so a certificate that was just issued reaches every node now.
    private parkedRefreshRequested = false;
    private subscribedChannels = new Set<TraefikConfigUpdateChannel>();
    // Router config files as last written or read: what they hold, and the
    // file's size and mtime then. A file whose stat still matches isn't read
    // and parsed again every cycle.
    private routerConfigOnDisk = new Map<
        string,
        { json: string; size: number; mtimeMs: number }
    >();

    constructor() {}

    private readonly handleUpdateSignal = (reason: string): void => {
        if (!this.isRunning || this.updateSignalTimer) return;
        logger.debug(`Traefik config update signal received (${reason})`);
        this.updateSignalTimer = setTimeout(() => {
            this.updateSignalTimer = null;
            this.parkedRefreshRequested = true;
            this.runCycle(true).catch((error) => {
                logger.error(
                    "Error handling traefik config update signal:",
                    error
                );
            });
        }, UPDATE_SIGNAL_DEBOUNCE_MS);
    };

    private runCycle(forceRerun: boolean): Promise<void> {
        if (this.cycleInFlight) {
            if (forceRerun) this.rerunRequested = true;
            return this.cycleInFlight;
        }

        this.cycleInFlight = (async () => {
            try {
                do {
                    this.rerunRequested = false;
                    await this.HandleTraefikConfig();
                } while (this.rerunRequested && this.isRunning);
            } finally {
                this.cycleInFlight = null;
            }
        })();
        return this.cycleInFlight;
    }

    /**
     * Subscribe to update signals for this exit node and for all nodes.
     * Retried every cycle until it sticks: the exit node may not be
     * registered yet at startup, and a subscribe can fail while Redis is
     * unavailable.
     */
    private async ensureUpdateSubscriptions(): Promise<void> {
        const channels: TraefikConfigUpdateChannel[] = ["all"];
        try {
            const exitNodeId = await getCurrentExitNodeId();
            if (exitNodeId) channels.push(exitNodeId);
        } catch (error) {
            logger.debug(
                "Could not resolve exit node for config update signals yet:",
                error
            );
        }

        for (const channel of channels) {
            if (this.subscribedChannels.has(channel)) continue;
            try {
                const ok = await subscribeTraefikConfigUpdates(
                    channel,
                    this.handleUpdateSignal
                );
                if (ok) {
                    this.subscribedChannels.add(channel);
                    logger.debug(
                        `Subscribed to traefik config update signals for ${channel === "all" ? "all exit nodes" : `exit node ${channel}`}`
                    );
                }
            } catch (error) {
                logger.warn(
                    `Failed to subscribe to traefik config update signals for ${channel}:`,
                    error
                );
            }
        }
    }

    /**
     * Start monitoring certificates
     */
    private scheduleNextExecution(): void {
        const intervalMs = config.getRawConfig().traefik.monitor_interval;
        const now = Date.now();
        const nextExecution = Math.ceil(now / intervalMs) * intervalMs;
        const delay = nextExecution - now;

        this.timeoutId = setTimeout(async () => {
            try {
                await this.ensureUpdateSubscriptions();
                await this.runCycle(false);
            } catch (error) {
                logger.error("Error during certificate monitoring:", error);
            }

            if (this.isRunning) {
                this.scheduleNextExecution(); // Schedule the next execution
            }
        }, delay);
    }

    async start(): Promise<void> {
        if (this.isRunning) {
            logger.info("Certificate monitor is already running");
            return;
        }
        this.isRunning = true;
        logger.info(`Starting certificate monitor for exit node`);

        // Ensure certificates directory exists
        await this.ensureDirectoryExists(
            config.getRawConfig().traefik.certificates_path
        );

        // Initialize local certificate state
        this.lastLocalCertificateState = await this.scanLocalCertificateState();
        logger.info(
            `Found ${this.lastLocalCertificateState.size} existing certificate directories`
        );

        await this.ensureUpdateSubscriptions();

        // Run initial check
        await this.runCycle(false);

        // Start synchronized scheduling
        this.scheduleNextExecution();

        logger.info(
            `Certificate monitor started with synchronized ${
                config.getRawConfig().traefik.monitor_interval
            }ms interval`
        );
    }
    /**
     * Stop monitoring certificates
     */
    stop(): void {
        if (!this.isRunning) {
            logger.info("Certificate monitor is not running");
            return;
        }

        if (this.intervalId) {
            clearInterval(this.intervalId);
            this.intervalId = null;
        }

        if (this.timeoutId) {
            clearTimeout(this.timeoutId);
            this.timeoutId = null;
        }

        if (this.updateSignalTimer) {
            clearTimeout(this.updateSignalTimer);
            this.updateSignalTimer = null;
        }

        for (const channel of this.subscribedChannels) {
            unsubscribeTraefikConfigUpdates(
                channel,
                this.handleUpdateSignal
            ).catch((error) => {
                logger.warn(
                    `Failed to unsubscribe from traefik config update signals for ${channel}:`,
                    error
                );
            });
        }
        this.subscribedChannels.clear();

        this.isRunning = false;
        logger.info("Certificate monitor stopped");
    }

    /**
     * Scan local certificate directories to build current state
     */
    private async scanLocalCertificateState(): Promise<
        Map<
            string,
            {
                exists: boolean;
                lastModified: number | null;
                expiresAt: number | null;
                wildcard: boolean;
            }
        >
    > {
        const state = new Map();
        const certsPath = config.getRawConfig().traefik.certificates_path;

        try {
            if (!fs.existsSync(certsPath)) {
                return state;
            }

            const certDirs = fs.readdirSync(certsPath, { withFileTypes: true });

            for (const dirent of certDirs) {
                if (!dirent.isDirectory()) continue;

                const domain = dirent.name;
                const domainDir = path.join(certsPath, domain);
                const certPath = path.join(domainDir, "cert.pem");
                const keyPath = path.join(domainDir, "key.pem");
                const lastUpdatePath = path.join(domainDir, ".last_update");
                const wildcardPath = path.join(domainDir, ".wildcard");

                const certExists = await this.fileExists(certPath);
                const keyExists = await this.fileExists(keyPath);
                const lastUpdateExists = await this.fileExists(lastUpdatePath);
                const wildcardExists = await this.fileExists(wildcardPath);

                let lastModified: Date | null = null;
                let expiresAt: number | null = null;
                let wildcard = false;
                const expiresAtPath = path.join(domainDir, ".expires_at");
                const expiresAtExists = await this.fileExists(expiresAtPath);

                if (expiresAtExists) {
                    try {
                        const expiresAtStr = fs
                            .readFileSync(expiresAtPath, "utf8")
                            .trim();
                        expiresAt = parseInt(expiresAtStr, 10);
                        if (isNaN(expiresAt)) {
                            expiresAt = null;
                        }
                    } catch {
                        expiresAt = null;
                    }
                }

                if (lastUpdateExists) {
                    try {
                        const lastUpdateStr = fs
                            .readFileSync(lastUpdatePath, "utf8")
                            .trim();
                        lastModified = new Date(lastUpdateStr);
                    } catch {
                        // If we can't read the last update, fall back to file stats
                        try {
                            const stats = fs.statSync(certPath);
                            lastModified = stats.mtime;
                        } catch {
                            lastModified = null;
                        }
                    }
                }

                // Check if this is a wildcard certificate
                if (wildcardExists) {
                    try {
                        const wildcardContent = fs
                            .readFileSync(wildcardPath, "utf8")
                            .trim();
                        wildcard = wildcardContent === "true";
                    } catch (error) {
                        logger.warn(
                            `Could not read wildcard file for ${domain}:`,
                            error
                        );
                    }
                }

                state.set(domain, {
                    exists:
                        certExists &&
                        keyExists &&
                        !isLocalCertificateExpired(
                            expiresAt,
                            Math.floor(Date.now() / 1000)
                        ),
                    lastModified: lastModified
                        ? Math.floor(lastModified.getTime() / 1000)
                        : null,
                    expiresAt,
                    wildcard
                });
            }
        } catch (error) {
            logger.error("Error scanning local certificate state:", error);
        }

        return state;
    }

    /**
     * Check if we need to fetch certificates from remote
     */
    private shouldFetchCertificates(currentDomains: Set<string>): boolean {
        // Always fetch on first run
        if (!this.lastCertificateFetch) {
            return true;
        }

        const dayInMs = 24 * 60 * 60 * 1000;
        const timeSinceLastFetch =
            Date.now() - this.lastCertificateFetch.getTime();

        // Fetch if it's been more than 24 hours (daily routine check)
        if (timeSinceLastFetch > dayInMs) {
            logger.info("Fetching certificates due to 24-hour renewal check");
            return true;
        }

        // Filter out domains covered by wildcard certificates
        const domainsNeedingCerts = new Set<string>();
        for (const domain of currentDomains) {
            if (
                !isDomainCoveredByWildcard(
                    domain,
                    this.lastLocalCertificateState
                )
            ) {
                domainsNeedingCerts.add(domain);
            }
        }

        // Fetch if domains needing certificates have changed
        const lastDomainsNeedingCerts = new Set<string>();
        for (const domain of this.lastKnownDomains) {
            if (
                !isDomainCoveredByWildcard(
                    domain,
                    this.lastLocalCertificateState
                )
            ) {
                lastDomainsNeedingCerts.add(domain);
            }
        }

        if (
            domainsNeedingCerts.size !== lastDomainsNeedingCerts.size ||
            !Array.from(domainsNeedingCerts).every((domain) =>
                lastDomainsNeedingCerts.has(domain)
            )
        ) {
            logger.info(
                "Fetching certificates due to domain changes (after wildcard filtering)"
            );
            return true;
        }

        // Check if any local certificates are missing (needs immediate fetch)
        for (const domain of domainsNeedingCerts) {
            const localState = this.lastLocalCertificateState.get(domain);
            if (!localState || !localState.exists) {
                logger.info(
                    `Fetching certificates due to missing local cert for ${domain}`
                );
                return true;
            }
        }

        // For expiry checks, throttle to every 6 hours to avoid querying the
        // API/DB on every monitor loop. The certificate-service renews certs
        // 45 days before expiry, so checking every 6 hours is plenty frequent
        // to pick up renewed certs promptly.
        if (timeSinceLastFetch > RENEWAL_CHECK_INTERVAL_MS) {
            // Check non-wildcard certs for expiry (within 45 days to match
            // the server-side renewal window in certificate-service)
            for (const domain of domainsNeedingCerts) {
                const localState = this.lastLocalCertificateState.get(domain);
                if (localState?.expiresAt) {
                    const nowInSeconds = Math.floor(Date.now() / 1000);
                    const secondsUntilExpiry =
                        localState.expiresAt - nowInSeconds;
                    const daysUntilExpiry = secondsUntilExpiry / (60 * 60 * 24);
                    if (daysUntilExpiry < 15) {
                        logger.info(
                            `Fetching certificates due to upcoming expiry for ${domain} (${Math.round(daysUntilExpiry)} days remaining)`
                        );
                        return true;
                    }
                }
            }

            // Also check wildcard certificates for expiry. These are not
            // included in domainsNeedingCerts since their subdomains are
            // filtered out, so we must check them separately.
            for (const [certDomain, state] of this.lastLocalCertificateState) {
                if (state.exists && state.wildcard && state.expiresAt) {
                    const nowInSeconds = Math.floor(Date.now() / 1000);
                    const secondsUntilExpiry = state.expiresAt - nowInSeconds;
                    const daysUntilExpiry = secondsUntilExpiry / (60 * 60 * 24);
                    if (daysUntilExpiry < 15) {
                        logger.info(
                            `Fetching certificates due to upcoming expiry for wildcard cert ${certDomain} (${Math.round(daysUntilExpiry)} days remaining)`
                        );
                        return true;
                    }
                }
            }
        }

        return false;
    }

    /**
     * Main monitoring logic
     */
    lastActiveDomains: Set<string> = new Set();
    public async HandleTraefikConfig(): Promise<void> {
        try {
            // Get all active domains for this exit node via HTTP call
            const getTraefikConfig = await this.internalGetTraefikConfig();

            if (!getTraefikConfig) {
                logger.error(
                    "Failed to fetch active domains from traefik config"
                );
                return;
            }

            const { domains, traefikConfig } = getTraefikConfig;

            // Log if domains changed: only the difference, since a node
            // routes thousands of domains
            const added = [...domains].filter(
                (domain) => !this.lastActiveDomains.has(domain)
            );
            const removed = [...this.lastActiveDomains].filter(
                (domain) => !domains.has(domain)
            );
            if (added.length > 0 || removed.length > 0) {
                const sample = (list: string[]) =>
                    list.length > 10
                        ? `${list.slice(0, 10).join(", ")} and ${list.length - 10} more`
                        : list.join(", ");
                logger.info(
                    `Active domains changed for exit node (${domains.size} total)` +
                        (added.length ? `, added: ${sample(added)}` : "") +
                        (removed.length ? `, removed: ${sample(removed)}` : "")
                );
                this.lastActiveDomains = new Set(domains);
            }

            const pangolinCertMode =
                process.env.CERT_MODE === "pangolin" &&
                build != "oss" &&
                (await license.hasTier(["personal", "tier2", "enterprise"]));

            if (pangolinCertMode) {
                // Resources no exit node routes yet still get their
                // certificate here, so visitors see the catch-all 404 page
                // instead of a TLS error. Added after the change log above
                // so it keeps listing only routed domains.
                const parkedDomains = await this.getParkedDomains();
                for (const domain of parkedDomains) {
                    domains.add(domain);
                }

                // Scan current local certificate state
                this.lastLocalCertificateState =
                    await this.scanLocalCertificateState();

                // Only fetch certificates if needed (domain changes, missing certs, or daily renewal check)
                let validCertificates: Array<{
                    id: number;
                    domain: string;
                    wildcard: boolean | null;
                    certFile: string | null;
                    keyFile: string | null;
                    expiresAt: number | null;
                    updatedAt?: number | null;
                }> = [];

                if (this.shouldFetchCertificates(domains)) {
                    // Filter out domains that are already covered by wildcard certificates
                    const domainsToFetch = new Set<string>();
                    for (const domain of domains) {
                        if (
                            !isDomainCoveredByWildcard(
                                domain,
                                this.lastLocalCertificateState
                            )
                        ) {
                            domainsToFetch.add(domain);
                        } else {
                            logger.debug(
                                `Domain ${domain} is covered by existing wildcard certificate, skipping fetch`
                            );
                        }
                    }

                    // Also include wildcard cert base domains that are
                    // expiring so a renewed one is picked up even though
                    // their subdomains were filtered out above. Each is
                    // checked at most every RENEWAL_CHECK_INTERVAL_MS: one
                    // that is never renewed (failed domain, inactive org)
                    // would otherwise be asked for on every fetch.
                    const now = Date.now();
                    let expiringWildcards = 0;
                    for (const [certDomain, state] of this
                        .lastLocalCertificateState) {
                        if (state.exists && state.wildcard && state.expiresAt) {
                            const daysUntilExpiry =
                                (state.expiresAt - now / 1000) / (60 * 60 * 24);
                            if (daysUntilExpiry >= 45) continue;
                            const lastChecked =
                                this.wildcardRenewalCheckedAt.get(certDomain);
                            if (
                                lastChecked &&
                                now - lastChecked < RENEWAL_CHECK_INTERVAL_MS
                            ) {
                                continue;
                            }
                            this.wildcardRenewalCheckedAt.set(certDomain, now);
                            domainsToFetch.add(certDomain);
                            expiringWildcards++;
                            logger.debug(
                                `Including expiring wildcard cert domain ${certDomain} in fetch (${Math.round(daysUntilExpiry)} days remaining)`
                            );
                        }
                    }
                    if (expiringWildcards > 0) {
                        logger.info(
                            `Checking ${expiringWildcards} expiring wildcard certificates for renewals`
                        );
                    }

                    if (domainsToFetch.size > 0) {
                        // Which certificate each domain has, without the
                        // PEMs (kept in this process for a minute). Only
                        // the ones missing on disk or newer than the local
                        // copy are fetched with their certificate and key:
                        // a fetch runs on every routed-domain change, and
                        // fetching every PEM each time moved ~10 KB per
                        // domain from Redis (9 MB per fetch on a pop with
                        // ~900 domains, ~100 times an hour).
                        const certInfos =
                            await getValidCertificateInfoForDomains(
                                domainsToFetch
                            );
                        const needFiles = new Set<string>();
                        for (const info of certInfos) {
                            if (await this.certificateFilesOutdated(info)) {
                                needFiles.add(info.queriedDomain);
                            }
                        }
                        const withFiles =
                            needFiles.size > 0
                                ? await getValidCertificatesForDomains(
                                      needFiles,
                                      true
                                  )
                                : [];
                        const withFilesByDomain = new Map(
                            withFiles.map((cert) => [cert.queriedDomain, cert])
                        );
                        // Up-to-date certificates go through without PEMs:
                        // processValidCertificates keeps their files.
                        validCertificates = certInfos.map(
                            (info) =>
                                withFilesByDomain.get(info.queriedDomain) ??
                                info
                        );
                        this.lastCertificateFetch = new Date();
                        this.lastKnownDomains = new Set(domains);

                        logger.info(
                            `Fetched ${certInfos.length} certificates from remote, ${withFiles.length} with files (${domains.size - domainsToFetch.size} domains covered by wildcards)`
                        );

                        // Download and decrypt new certificates
                        await this.processValidCertificates(validCertificates);
                    } else {
                        logger.info(
                            "All domains are covered by existing wildcard certificates, no fetch needed"
                        );
                        this.lastCertificateFetch = new Date();
                        this.lastKnownDomains = new Set(domains);
                    }

                    // Always ensure all existing certificates (including wildcards) are in the config
                    await this.updateDynamicConfigFromLocalCerts(domains);
                } else {
                    // const timeSinceLastFetch = this.lastCertificateFetch
                    //     ? Math.round(
                    //           (Date.now() -
                    //               this.lastCertificateFetch.getTime()) /
                    //               (1000 * 60)
                    //       )
                    //     : 0;

                    // logger.debug(
                    //     `Skipping certificate fetch - no changes detected and within 24-hour window (last fetch: ${timeSinceLastFetch} minutes ago)`
                    // );

                    // Still need to ensure config is up to date with existing certificates
                    await this.updateDynamicConfigFromLocalCerts(domains);
                }

                // Clean up certificates for domains no longer in use
                await this.cleanupUnusedCertificates(domains);

                // wait 1 second for traefik to pick up the new certificates
                await new Promise((resolve) => setTimeout(resolve, 500));
            }

            // Swap inline mTLS CA PEMs for files in the certificates dir
            const mtlsCaFiles = this.writeMtlsCaFiles(traefikConfig);

            // Write the traefik config to the router config file (or its
            // chunks) if changed
            const dynamicConfigWritten =
                await this.writeTraefikDynamicConfig(traefikConfig);

            // Only remove stale CA files once the config on disk no longer
            // references them
            if (dynamicConfigWritten) {
                this.cleanupUnusedMtlsCaFiles(mtlsCaFiles);
            }

            // Send domains to SNI proxy
            let exitNodeForSni: typeof exitNodes.$inferSelect | undefined;
            try {
                if (config.getRawConfig().gerbil.exit_node_name) {
                    const exitNodeName =
                        config.getRawConfig().gerbil.exit_node_name!;
                    [exitNodeForSni] = await db
                        .select()
                        .from(exitNodes)
                        .where(eq(exitNodes.name, exitNodeName))
                        .limit(1);
                } else {
                    [exitNodeForSni] = await db
                        .select()
                        .from(exitNodes)
                        .limit(1);
                }
                if (exitNodeForSni) {
                    await sendToExitNode(exitNodeForSni, {
                        localPath: "/update-local-snis",
                        method: "POST",
                        data: {
                            fullDomains: [
                                ...Array.from(domains),
                                ...config.getRawConfig().traefik.static_domains
                            ]
                        }
                    });
                } else {
                    logger.warn(
                        "No exit node found. Has gerbil registered yet?"
                    );
                }
            } catch (err) {
                // sendToExitNode already logs the underlying connection
                // error at the appropriate level (warn before the exit node
                // has checked in since startup, error after), so avoid
                // double-logging it as an error here.
                if (
                    exitNodeForSni &&
                    !hasExitNodeCheckedIn(exitNodeForSni.exitNodeId)
                ) {
                    logger.warn("Failed to post domains to SNI proxy:", err);
                } else {
                    logger.error("Failed to post domains to SNI proxy:", err);
                }
            }

            // Update active domains tracking
            this.activeDomains = domains;
        } catch (error) {
            logger.error("Error in traefik config monitoring cycle:", error);
        }
    }

    /**
     * Hosts of not-yet-routed resources that have a valid certificate. On
     * error, keeps the last good list, so a database blip doesn't start
     * the grace period that deletes their certificates.
     */
    private lastParkedDomains = new Set<string>();
    private async getParkedDomains(): Promise<Set<string>> {
        const fresh = this.parkedRefreshRequested;
        this.parkedRefreshRequested = false;
        try {
            const parked = await getParkedCertDomains({ fresh });
            if (parked.size !== this.lastParkedDomains.size) {
                logger.info(
                    `Loading certificates for ${parked.size} not yet routed domains`
                );
            }
            this.lastParkedDomains = parked;
        } catch (error) {
            // try the database again next cycle
            if (fresh) this.parkedRefreshRequested = true;
            logger.error(
                "Failed to get not yet routed domains, keeping the last list:",
                error
            );
        }
        return this.lastParkedDomains;
    }

    /**
     * Get all domains currently in use from traefik config API
     */
    private async internalGetTraefikConfig(): Promise<{
        domains: Set<string>;
        traefikConfig: any;
    } | null> {
        let traefikConfig;
        try {
            const currentExitNode = await getCurrentExitNodeId();

            const maintenancePort = config.getRawConfig().server.next_port;
            const maintenanceHost =
                config.getRawConfig().server.internal_hostname;
            const pangolinUIUrl = `http://${maintenanceHost}:${maintenancePort}`;
            const aiGatewayUrl =
                config.getRawConfig().server.ai_gateway_override ||
                `http://${maintenanceHost}:${
                    config.getRawConfig().server.ai_gateway_port
                }`;

            // logger.debug(`Fetching traefik config for exit node: ${currentExitNode}`);
            traefikConfig = await getTraefikConfig(
                // this is called by the local exit node to get its own config
                currentExitNode,
                config.getRawConfig().traefik.site_types,
                build == "oss", // filter out the namespace domains in open source
                build != "oss", // generate the login pages on the cloud and hybrid,
                build == "saas"
                    ? false
                    : config.getRawConfig().traefik.allow_raw_resources, // dont allow raw resources on saas otherwise use config
                pangolinUIUrl, // generate maintenance pages on cloud and hybrid
                pangolinUIUrl, // generate browser gateway targets on cloud and hybrid
                aiGatewayUrl,
                getErrorPagesUrl()
            );

            const domains = new Set<string>();

            if (traefikConfig?.http?.routers) {
                for (const router of Object.values<any>(
                    traefikConfig.http.routers
                )) {
                    if (router.rule && typeof router.rule === "string") {
                        for (const domain of domainsFromHostRule(router.rule)) {
                            domains.add(domain);
                        }
                    }
                }
            }

            // logger.debug(
            //     `Successfully retrieved traefik config: ${JSON.stringify(traefikConfig)}`
            // );

            const badgerMiddlewareName = "badger";
            if (traefikConfig?.http?.middlewares) {
                traefikConfig.http.middlewares[badgerMiddlewareName] = {
                    plugin: {
                        [badgerMiddlewareName]: {
                            apiBaseUrl: new URL(
                                "/api/v1",
                                `http://${
                                    config.getRawConfig().server
                                        .internal_hostname
                                }:${config.getRawConfig().server.internal_port}`
                            ).href,
                            userSessionCookieName:
                                config.getRawConfig().server
                                    .session_cookie_name,

                            accessTokenQueryParam:
                                config.getRawConfig().server
                                    .resource_access_token_param,

                            accessTokenIdHeader:
                                config.getRawConfig().server
                                    .resource_access_token_headers.id,

                            accessTokenHeader:
                                config.getRawConfig().server
                                    .resource_access_token_headers.token,

                            resourceSessionRequestParam:
                                config.getRawConfig().server
                                    .resource_session_request_param,

                            remoteUserIdHeader:
                                config.getRawConfig().server.remote_headers
                                    .user_id,

                            remoteVirtualApiKeyIdHeader:
                                config.getRawConfig().server.remote_headers
                                    .virtual_api_key_id,

                            remoteUserHeader:
                                config.getRawConfig().server.remote_headers
                                    .user,

                            remoteEmailHeader:
                                config.getRawConfig().server.remote_headers
                                    .email,

                            remoteNameHeader:
                                config.getRawConfig().server.remote_headers
                                    .name,

                            remoteRoleHeader:
                                config.getRawConfig().server.remote_headers.role
                        }
                    }
                };
            }

            // tcp:
            //     serversTransports:
            //         pp-transport-v1:
            //         proxyProtocol:
            //             version: 1
            //         pp-transport-v2:
            //         proxyProtocol:
            //             version: 2

            if (build != "saas") {
                // add the serversTransports section if not present
                if (traefikConfig.tcp && !traefikConfig.tcp.serversTransports) {
                    traefikConfig.tcp.serversTransports = {
                        "pp-transport-v1": { proxyProtocol: { version: 1 } },
                        "pp-transport-v2": { proxyProtocol: { version: 2 } }
                    };
                }
            }

            return { domains, traefikConfig };
        } catch (error) {
            // pull data out of the axios error to log
            if (axios.isAxiosError(error)) {
                logger.error("Error fetching traefik config:", {
                    message: error.message,
                    code: error.code,
                    status: error.response?.status,
                    statusText: error.response?.statusText,
                    url: error.config?.url,
                    method: error.config?.method
                });
            } else {
                logger.error("Error fetching traefik config:", error);
            }
            return null;
        }
    }

    /**
     * Write the traefik config as YAML to the router config file, or split
     * into chunk files when dynamic_router_config_chunks is set. Only the
     * files whose content changed are written. Returns false if a file could
     * not be written or removed, so what is on disk may still reference old
     * files.
     */
    private async writeTraefikDynamicConfig(
        traefikConfig: any
    ): Promise<boolean> {
        const basePath =
            config.getRawConfig().traefik.dynamic_router_config_path;
        const chunks =
            config.getRawConfig().traefik.dynamic_router_config_chunks;

        const files = new Map<string, any>();
        if (chunks > 0) {
            splitRouterConfig(traefikConfig, chunks).forEach((chunk, index) =>
                files.set(routerConfigChunkPath(basePath, index), chunk)
            );
        } else {
            files.set(basePath, traefikConfig);
        }

        let ok = true;
        let written = 0;
        for (const [filePath, content] of files) {
            const json = JSON.stringify(content);
            if (this.readRouterConfigJson(filePath) === json) continue;
            try {
                this.atomicWriteFileSync(
                    filePath,
                    yaml.dump(content, { noRefs: true })
                );
                const stats = fs.statSync(filePath);
                this.routerConfigOnDisk.set(filePath, {
                    json,
                    size: stats.size,
                    mtimeMs: stats.mtimeMs
                });
                written++;
            } catch (err) {
                this.routerConfigOnDisk.delete(filePath);
                logger.error(
                    `Failed to write traefik dynamic config ${filePath}:`,
                    err
                );
                ok = false;
            }
        }

        // Removed after the new files are written: Traefik keeps the first
        // copy of a name defined in two files, so switching layouts never
        // leaves a router undefined.
        if (!this.removeStaleRouterConfigFiles(basePath, files)) {
            ok = false;
        }

        if (written > 0) {
            logger.info(
                chunks > 0
                    ? `Traefik dynamic config updated (${written} of ${chunks} files)`
                    : "Traefik dynamic config updated"
            );
        }
        return ok;
    }

    /**
     * JSON of the config in a router config file, or "" if it is missing or
     * unreadable.
     */
    private readRouterConfigJson(filePath: string): string {
        let stats: fs.Stats;
        try {
            stats = fs.statSync(filePath);
        } catch {
            this.routerConfigOnDisk.delete(filePath);
            return "";
        }

        const known = this.routerConfigOnDisk.get(filePath);
        if (
            known &&
            known.size === stats.size &&
            known.mtimeMs === stats.mtimeMs
        ) {
            return known.json;
        }

        try {
            const json = JSON.stringify(
                yaml.load(fs.readFileSync(filePath, "utf8"))
            );
            this.routerConfigOnDisk.set(filePath, {
                json,
                size: stats.size,
                mtimeMs: stats.mtimeMs
            });
            return json;
        } catch {
            this.routerConfigOnDisk.delete(filePath);
            return "";
        }
    }

    /**
     * Remove router config files of another layout: the single file once
     * chunks are on, chunks once they are off, and chunks past the count.
     */
    private removeStaleRouterConfigFiles(
        basePath: string,
        current: Map<string, any>
    ): boolean {
        const dir = path.dirname(basePath);
        let ok = true;
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch (err) {
            logger.error(`Failed to list ${dir}:`, err);
            return false;
        }

        for (const entry of entries) {
            if (!entry.isFile() || !isRouterConfigFile(basePath, entry.name)) {
                continue;
            }
            const filePath = path.join(dir, entry.name);
            if (current.has(filePath)) continue;
            try {
                fs.rmSync(filePath, { force: true });
                this.routerConfigOnDisk.delete(filePath);
                logger.info(`Removed old traefik dynamic config ${entry.name}`);
            } catch (err) {
                logger.error(
                    `Failed to remove old traefik dynamic config ${filePath}:`,
                    err
                );
                ok = false;
            }
        }
        return ok;
    }

    /**
     * Replace inline PEM entries in tls.options[*].clientAuth.caFiles with
     * paths to files in the certificates directory. Files are named by a
     * hash of their content so a changed CA gets a new path, which changes
     * the dynamic config and makes Traefik reload it. Returns the set of
     * file paths the config now references.
     */
    private writeMtlsCaFiles(traefikConfig: any): Set<string> {
        const referenced = new Set<string>();
        const tlsOptions = traefikConfig?.tls?.options;
        if (!tlsOptions) {
            return referenced;
        }

        const certsPath = config.getRawConfig().traefik.certificates_path;

        for (const [optionsName, options] of Object.entries<any>(tlsOptions)) {
            const caFiles = options?.clientAuth?.caFiles;
            if (!Array.isArray(caFiles)) continue;

            const paths: string[] = [];
            for (const pem of caFiles) {
                if (typeof pem !== "string" || !pem.includes("-----BEGIN")) {
                    // Already a file path (or not something we can handle)
                    paths.push(pem);
                    continue;
                }

                const hash = createHash("sha256")
                    .update(pem)
                    .digest("hex")
                    .slice(0, 32);
                const caPath = path.join(
                    certsPath,
                    `${MTLS_CA_FILE_PREFIX}${hash}.pem`
                );
                try {
                    if (!fs.existsSync(caPath)) {
                        this.atomicWriteFileSync(caPath, pem, 0o644);
                        logger.info(
                            `Wrote mTLS CA file for TLS options ${optionsName}`
                        );
                    }
                    paths.push(caPath);
                    referenced.add(caPath);
                } catch (err) {
                    logger.error(
                        `Failed to write mTLS CA file for TLS options ${optionsName}, falling back to inline PEM:`,
                        err
                    );
                    paths.push(pem);
                }
            }

            options.clientAuth.caFiles = paths;
        }

        return referenced;
    }

    /**
     * Remove mTLS CA files from the certificates directory that the current
     * config no longer references
     */
    private cleanupUnusedMtlsCaFiles(referenced: Set<string>): void {
        const certsPath = config.getRawConfig().traefik.certificates_path;
        try {
            if (!fs.existsSync(certsPath)) return;

            for (const dirent of fs.readdirSync(certsPath, {
                withFileTypes: true
            })) {
                if (
                    !dirent.isFile() ||
                    !dirent.name.startsWith(MTLS_CA_FILE_PREFIX) ||
                    !dirent.name.endsWith(".pem")
                ) {
                    continue;
                }
                const filePath = path.join(certsPath, dirent.name);
                if (!referenced.has(filePath)) {
                    fs.rmSync(filePath, { force: true });
                    logger.info(`Removed unused mTLS CA file ${dirent.name}`);
                }
            }
        } catch (error) {
            logger.error("Error cleaning up mTLS CA files:", error);
        }
    }

    /**
     * Update dynamic config from existing local certificates without fetching from remote
     */
    private async updateDynamicConfigFromLocalCerts(
        domains: Set<string>
    ): Promise<void> {
        const dynamicConfigPath =
            config.getRawConfig().traefik.dynamic_cert_config_path;

        // Load existing dynamic config if it exists, otherwise initialize
        let dynamicConfig: any = { tls: { certificates: [] } };
        if (fs.existsSync(dynamicConfigPath)) {
            try {
                const fileContent = fs.readFileSync(dynamicConfigPath, "utf8");
                dynamicConfig = yaml.load(fileContent) || dynamicConfig;
                if (!dynamicConfig.tls)
                    dynamicConfig.tls = { certificates: [] };
                if (!Array.isArray(dynamicConfig.tls.certificates)) {
                    dynamicConfig.tls.certificates = [];
                }
            } catch (err) {
                logger.error("Failed to load existing dynamic config:", err);
            }
        }

        // Keep a copy of the original config for comparison
        const originalConfigYaml = yaml.dump(dynamicConfig, { noRefs: true });

        // Clear existing certificates and rebuild from local state
        dynamicConfig.tls.certificates = [];

        // Keep track of certificates we've already added to avoid duplicates
        const addedCertPaths = new Set<string>();

        for (const domain of domains) {
            // the domain's own certificate, otherwise the covering wildcard
            const certDomain = certificateDirForDomain(
                domain,
                this.lastLocalCertificateState
            );
            if (!certDomain) continue;

            const domainDir = path.join(
                config.getRawConfig().traefik.certificates_path,
                certDomain
            );
            const certPath = path.join(domainDir, "cert.pem");
            const keyPath = path.join(domainDir, "key.pem");

            if (!addedCertPaths.has(certPath)) {
                dynamicConfig.tls.certificates.push({
                    certFile: certPath,
                    keyFile: keyPath
                });
                addedCertPaths.add(certPath);
            }
        }

        // Only write the config if it has changed
        const newConfigYaml = yaml.dump(dynamicConfig, { noRefs: true });
        if (newConfigYaml !== originalConfigYaml) {
            this.atomicWriteFileSync(dynamicConfigPath, newConfigYaml);
            logger.info("Dynamic cert config updated from local certificates");
        }
    }

    /**
     * Process valid certificates - download and decrypt them
     */
    private async processValidCertificates(
        validCertificates: Array<{
            id: number;
            domain: string;
            wildcard: boolean | null;
            certFile: string | null;
            keyFile: string | null;
            expiresAt: number | null;
            updatedAt?: number | null;
        }>
    ): Promise<void> {
        const dynamicConfigPath =
            config.getRawConfig().traefik.dynamic_cert_config_path;

        // Load existing dynamic config if it exists, otherwise initialize
        let dynamicConfig: any = { tls: { certificates: [] } };
        if (fs.existsSync(dynamicConfigPath)) {
            try {
                const fileContent = fs.readFileSync(dynamicConfigPath, "utf8");
                dynamicConfig = yaml.load(fileContent) || dynamicConfig;
                if (!dynamicConfig.tls)
                    dynamicConfig.tls = { certificates: [] };
                if (!Array.isArray(dynamicConfig.tls.certificates)) {
                    dynamicConfig.tls.certificates = [];
                }
            } catch (err) {
                logger.error("Failed to load existing dynamic config:", err);
            }
        }

        // Keep a copy of the original config for comparison
        const originalConfigYaml = yaml.dump(dynamicConfig, { noRefs: true });

        for (const cert of validCertificates) {
            try {
                const hasFiles =
                    !!cert.certFile &&
                    !!cert.keyFile &&
                    cert.certFile.length > 0 &&
                    cert.keyFile.length > 0;

                const domainDir = path.join(
                    config.getRawConfig().traefik.certificates_path,
                    cert.domain
                );
                const certPath = path.join(domainDir, "cert.pem");
                const keyPath = path.join(domainDir, "key.pem");
                const lastUpdatePath = path.join(domainDir, ".last_update");

                // Check if we need to update the certificate
                const shouldUpdate = await this.shouldUpdateCertificate(
                    cert,
                    certPath,
                    keyPath,
                    lastUpdatePath
                );

                // Fetched without PEMs because the local copy was current
                // (see HandleTraefikConfig). If it has changed since, the
                // next fetch brings the files.
                if (!hasFiles && shouldUpdate) {
                    logger.warn(
                        `Certificate for domain ${cert.domain} is missing cert or key file`
                    );
                    continue;
                }

                await this.ensureDirectoryExists(domainDir);

                if (shouldUpdate) {
                    logger.info(
                        `Processing certificate for domain: ${cert.domain}`
                    );

                    // Write atomically (temp file + rename) so Traefik's
                    // file watcher never observes a partially written
                    // cert/key and fails with "failed to find any PEM data".
                    this.atomicWriteFileSync(certPath, cert.certFile!, 0o644);
                    this.atomicWriteFileSync(keyPath, cert.keyFile!, 0o600);

                    // Write/update .last_update file with current timestamp
                    this.atomicWriteFileSync(
                        lastUpdatePath,
                        new Date().toISOString()
                    );

                    // Check if this is a wildcard certificate and store it
                    const wildcardPath = path.join(domainDir, ".wildcard");
                    this.atomicWriteFileSync(
                        wildcardPath,
                        cert.wildcard ? "true" : "false"
                    );

                    logger.info(
                        `Certificate updated for domain: ${cert.domain}${cert.wildcard ? " (wildcard)" : ""}`
                    );
                }

                // Always update expiry tracking when we fetch a certificate,
                // even if the cert content didn't change
                if (cert.expiresAt) {
                    const expiresAtPath = path.join(domainDir, ".expires_at");
                    this.atomicWriteFileSync(
                        expiresAtPath,
                        cert.expiresAt.toString()
                    );
                }

                // Update local state tracking
                this.lastLocalCertificateState.set(cert.domain, {
                    exists: true,
                    lastModified: Math.floor(Date.now() / 1000),
                    expiresAt: cert.expiresAt,
                    wildcard: cert.wildcard
                });

                // Always ensure the config entry exists and is up to date
                const certEntry = {
                    certFile: certPath,
                    keyFile: keyPath
                };
                // Remove any existing entry for this cert/key path
                dynamicConfig.tls.certificates =
                    dynamicConfig.tls.certificates.filter(
                        (entry: any) =>
                            entry.certFile !== certEntry.certFile ||
                            entry.keyFile !== certEntry.keyFile
                    );
                dynamicConfig.tls.certificates.push(certEntry);
            } catch (error) {
                logger.error(
                    `Error processing certificate for domain ${cert.domain}:`,
                    error
                );
            }
        }

        // Only write the config if it has changed
        const newConfigYaml = yaml.dump(dynamicConfig, { noRefs: true });
        if (newConfigYaml !== originalConfigYaml) {
            this.atomicWriteFileSync(dynamicConfigPath, newConfigYaml);
            logger.info("Dynamic cert config updated");
        }
    }

    /**
     * True if the certificate's files on disk are missing or older than the
     * certificate in the database, so its PEMs have to be fetched.
     */
    private async certificateFilesOutdated(cert: {
        id: number;
        domain: string;
        expiresAt: number | null;
        updatedAt?: number | null;
    }): Promise<boolean> {
        const domainDir = path.join(
            config.getRawConfig().traefik.certificates_path,
            cert.domain
        );
        return this.shouldUpdateCertificate(
            cert,
            path.join(domainDir, "cert.pem"),
            path.join(domainDir, "key.pem"),
            path.join(domainDir, ".last_update")
        );
    }

    /**
     * Check if certificate should be updated
     */
    private async shouldUpdateCertificate(
        cert: {
            id: number;
            domain: string;
            expiresAt: number | null;
            updatedAt?: number | null;
        },
        certPath: string,
        keyPath: string,
        lastUpdatePath: string
    ): Promise<boolean> {
        try {
            // If files don't exist, we need to create them
            const certExists = await this.fileExists(certPath);
            const keyExists = await this.fileExists(keyPath);
            const lastUpdateExists = await this.fileExists(lastUpdatePath);

            if (!certExists || !keyExists || !lastUpdateExists) {
                return true;
            }

            // Read last update time from .last_update file
            let lastUpdateTime: number | null = null;
            try {
                const lastUpdateStr = fs
                    .readFileSync(lastUpdatePath, "utf8")
                    .trim();
                lastUpdateTime = Math.floor(
                    new Date(lastUpdateStr).getTime() / 1000
                );
            } catch {
                lastUpdateTime = null;
            }

            // Use updatedAt from cert, fallback to expiresAt if not present
            const dbUpdateTime = cert.updatedAt ?? cert.expiresAt;

            if (!dbUpdateTime) {
                // If no update time in DB, always update
                return true;
            }

            // If DB updatedAt is newer than last update file, update
            if (!lastUpdateTime || dbUpdateTime > lastUpdateTime) {
                return true;
            }

            return false;
        } catch (error) {
            logger.error(
                `Error checking certificate update status for ${cert.domain}:`,
                error
            );
            return true; // When in doubt, update
        }
    }

    /**
     * Clean up certificates for domains no longer in use
     */
    private async cleanupUnusedCertificates(
        currentActiveDomains: Set<string>
    ): Promise<void> {
        try {
            const certsPath = config.getRawConfig().traefik.certificates_path;
            const dynamicConfigPath =
                config.getRawConfig().traefik.dynamic_cert_config_path;

            // Load existing dynamic config if it exists
            let dynamicConfig: any = { tls: { certificates: [] } };
            if (fs.existsSync(dynamicConfigPath)) {
                try {
                    const fileContent = fs.readFileSync(
                        dynamicConfigPath,
                        "utf8"
                    );
                    dynamicConfig = yaml.load(fileContent) || dynamicConfig;
                    if (!dynamicConfig.tls)
                        dynamicConfig.tls = { certificates: [] };
                    if (!Array.isArray(dynamicConfig.tls.certificates)) {
                        dynamicConfig.tls.certificates = [];
                    }
                } catch (err) {
                    logger.error(
                        "Failed to load existing dynamic config:",
                        err
                    );
                }
            }

            const certDirs = fs.readdirSync(certsPath, {
                withFileTypes: true
            });

            let configChanged = false;

            // Only the directories Traefik loads for an active domain are in
            // use: a domain's own certificate, or the wildcard covering it.
            // Expired ones count as missing (see scanLocalCertificateState).
            const dirsInUse = certificateDirsInUse(
                currentActiveDomains,
                this.lastLocalCertificateState
            );
            const now = Date.now();

            for (const dirent of certDirs) {
                if (!dirent.isDirectory()) continue;

                const dirName = dirent.name;

                if (dirsInUse.has(dirName)) {
                    // Still in use - remove from pending deletion if it was queued
                    if (this.pendingDeletion.has(dirName)) {
                        logger.info(
                            `Certificate ${dirName} is active again, cancelling pending deletion`
                        );
                        this.pendingDeletion.delete(dirName);
                    }
                    continue;
                }

                // Unused - start the grace period or count another cycle
                const pending = this.pendingDeletion.get(dirName);
                if (!pending) {
                    logger.info(
                        `Certificate ${dirName} is no longer in use. Will delete after ${CERT_CLEANUP_GRACE_MS / 1000}s and ${CERT_CLEANUP_GRACE_CYCLES} cycles.`
                    );
                    this.pendingDeletion.set(dirName, {
                        since: now,
                        cycles: 1
                    });
                } else {
                    pending.cycles++;
                    if (!isCleanupGraceOver(pending, now)) {
                        logger.debug(
                            `Certificate ${dirName} pending deletion: unused for ${pending.cycles} cycles`
                        );
                    } else {
                        // Grace period over - actually delete now
                        this.pendingDeletion.delete(dirName);
                        this.wildcardRenewalCheckedAt.delete(dirName);

                        const domainDir = path.join(certsPath, dirName);
                        logger.info(
                            `Cleaning up unused certificate directory: ${dirName}`
                        );
                        fs.rmSync(domainDir, { recursive: true, force: true });

                        // Remove from local state tracking
                        this.lastLocalCertificateState.delete(dirName);

                        // Remove from dynamic config
                        const certFilePath = path.join(domainDir, "cert.pem");
                        const keyFilePath = path.join(domainDir, "key.pem");
                        const before = dynamicConfig.tls.certificates.length;
                        dynamicConfig.tls.certificates =
                            dynamicConfig.tls.certificates.filter(
                                (entry: any) =>
                                    entry.certFile !== certFilePath &&
                                    entry.keyFile !== keyFilePath
                            );
                        if (dynamicConfig.tls.certificates.length !== before) {
                            configChanged = true;
                        }
                    }
                }
            }

            if (configChanged) {
                try {
                    this.atomicWriteFileSync(
                        dynamicConfigPath,
                        yaml.dump(dynamicConfig, { noRefs: true })
                    );
                    logger.info("Dynamic config updated after cleanup");
                } catch (err) {
                    logger.error(
                        "Failed to update dynamic config after cleanup:",
                        err
                    );
                }
            }
        } catch (error) {
            logger.error("Error during certificate cleanup:", error);
        }
    }

    /**
     * Ensure directory exists
     */
    private async ensureDirectoryExists(dirPath: string): Promise<void> {
        try {
            fs.mkdirSync(dirPath, { recursive: true });
        } catch (error) {
            logger.error(`Error creating directory ${dirPath}:`, error);
            throw error;
        }
    }

    /**
     * Write a file atomically by writing to a temp file in the same
     * directory and renaming it into place. This avoids Traefik (which
     * watches these files/directories) picking up a partially written
     * file and failing to parse it (e.g. "failed to find any PEM data").
     */
    private atomicWriteFileSync(
        filePath: string,
        data: string,
        mode?: number
    ): void {
        const dir = path.dirname(filePath);
        const tmpPath = path.join(
            dir,
            `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`
        );
        try {
            fs.writeFileSync(tmpPath, data, "utf8");
            if (mode !== undefined) {
                fs.chmodSync(tmpPath, mode);
            }
            fs.renameSync(tmpPath, filePath);
        } catch (error) {
            try {
                fs.rmSync(tmpPath, { force: true });
            } catch {}
            throw error;
        }
    }

    /**
     * Check if file exists
     */
    private async fileExists(filePath: string): Promise<boolean> {
        try {
            fs.accessSync(filePath);
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Force a certificate refresh regardless of cache state
     */
    public async forceCertificateRefresh(): Promise<void> {
        logger.info("Forcing certificate refresh");
        this.lastCertificateFetch = null;
        this.lastKnownDomains = new Set();
        await this.runCycle(true);
    }

    /**
     * Get current status
     */
    getStatus(): {
        isRunning: boolean;
        activeDomains: string[];
        monitorInterval: number;
        lastCertificateFetch: Date | null;
        localCertificateCount: number;
        wildcardCertificates: string[];
        domainsCoveredByWildcards: string[];
    } {
        const wildcardCertificates: string[] = [];
        const domainsCoveredByWildcards: string[] = [];

        // Find wildcard certificates
        for (const [domain, state] of this.lastLocalCertificateState) {
            if (state.exists && state.wildcard) {
                wildcardCertificates.push(domain);
            }
        }

        // Find domains covered by wildcards
        for (const domain of this.activeDomains) {
            if (
                isDomainCoveredByWildcard(
                    domain,
                    this.lastLocalCertificateState
                )
            ) {
                domainsCoveredByWildcards.push(domain);
            }
        }

        return {
            isRunning: this.isRunning,
            activeDomains: Array.from(this.activeDomains),
            monitorInterval:
                config.getRawConfig().traefik.monitor_interval || 10000,
            lastCertificateFetch: this.lastCertificateFetch,
            localCertificateCount: this.lastLocalCertificateState.size,
            wildcardCertificates,
            domainsCoveredByWildcards
        };
    }
}
