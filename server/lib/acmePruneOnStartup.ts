import fs from "fs";
import path from "path";
import { db, domains, redirects, resources, siteResources } from "@server/db";
import { build } from "@server/build";
import config from "@server/lib/config";
import logger from "@server/logger";
import { isNotNull } from "drizzle-orm";
import {
    AcmeJsonFile,
    findUnusedAcmeCerts,
    removeAcmeCerts
} from "./acmePrune";

/**
 * Collect every hostname Pangolin may still need a certificate for:
 * public and private resources (enabled or not), redirects, base domains
 * and the dashboard host, plus the configured keep list.
 */
async function collectUsedHosts(): Promise<string[]> {
    const hosts: string[] = [];

    const resourceRows = await db
        .select({ fullDomain: resources.fullDomain })
        .from(resources)
        .where(isNotNull(resources.fullDomain));
    for (const r of resourceRows) if (r.fullDomain) hosts.push(r.fullDomain);

    const siteResourceRows = await db
        .select({ fullDomain: siteResources.fullDomain })
        .from(siteResources)
        .where(isNotNull(siteResources.fullDomain));
    for (const r of siteResourceRows)
        if (r.fullDomain) hosts.push(r.fullDomain);

    const domainRows = await db
        .select({
            domainId: domains.domainId,
            baseDomain: domains.baseDomain
        })
        .from(domains);
    const baseById = new Map<string, string>();
    for (const d of domainRows) {
        if (!d.baseDomain) continue;
        hosts.push(d.baseDomain);
        baseById.set(d.domainId, d.baseDomain);
    }

    const redirectRows = await db
        .select({
            subdomain: redirects.subdomain,
            domainId: redirects.domainId
        })
        .from(redirects);
    for (const r of redirectRows) {
        const base = r.domainId ? baseById.get(r.domainId) : undefined;
        if (!base) continue;
        hosts.push(r.subdomain ? `${r.subdomain}.${base}` : base);
    }

    const dashboardUrl = config.getRawConfig().app.dashboard_url;
    if (dashboardUrl) {
        try {
            hosts.push(new URL(dashboardUrl).hostname);
        } catch {
            // ignore an invalid dashboard URL here, config validation reports it
        }
    }

    hosts.push(...(config.getRawConfig().acme?.prune_keep_domains ?? []));
    return hosts;
}

/**
 * Remove certificates that no resource, redirect, domain or dashboard uses
 * from acme.json. Runs once at startup, before the API is up: Traefik
 * waits for a healthy Pangolin, so on a full stack start it reads the
 * cleaned file. If Traefik is already running, it keeps its certificates
 * in memory and may write them back; the atomic rename below makes sure
 * the file is never left half written either way.
 *
 * Opt-in through acme.prune_unused_certs: "off" (default), "dry-run"
 * (log only) or "apply". Errors are logged and never block startup.
 */
export async function pruneUnusedAcmeCerts(): Promise<void> {
    try {
        await runPrune();
    } catch (err) {
        logger.error(`acmePrune: skipped, cleanup failed: ${err}`);
    }
}

async function runPrune(): Promise<void> {
    if (build == "saas") return;

    const rawConfig = config.getRawConfig();
    const mode = rawConfig.acme?.prune_unused_certs ?? "off";
    if (mode === "off") return;

    if (rawConfig.acme?.acme_http_endpoint) {
        logger.debug("acmePrune: acme.json is served over HTTP, skipping");
        return;
    }

    const acmeJsonPath =
        rawConfig.acme?.acme_json_path ?? "config/letsencrypt/acme.json";

    let stat: fs.Stats;
    try {
        stat = fs.statSync(acmeJsonPath);
    } catch {
        logger.debug(`acmePrune: "${acmeJsonPath}" not found, skipping`);
        return;
    }
    if (!stat.isFile()) {
        logger.info(
            `acmePrune: "${acmeJsonPath}" is not a file, pruning supports a single acme.json only`
        );
        return;
    }

    let acmeJson: AcmeJsonFile;
    try {
        acmeJson = JSON.parse(fs.readFileSync(acmeJsonPath, "utf8"));
    } catch (err) {
        logger.warn(`acmePrune: could not read "${acmeJsonPath}": ${err}`);
        return;
    }

    const usedHosts = await collectUsedHosts();
    const unused = findUnusedAcmeCerts(acmeJson, usedHosts);
    if (unused.length === 0) {
        logger.info("acmePrune: no unused certificates found");
        return;
    }

    for (const cert of unused) {
        logger.info(
            `acmePrune: ${mode === "apply" ? "removing" : "would remove"} [${cert.resolver}] ${cert.names.join(", ")}`
        );
    }
    if (mode !== "apply") {
        logger.info(
            `acmePrune: dry run, ${unused.length} unused certificate(s) found. Set acme.prune_unused_certs to "apply" to remove them.`
        );
        return;
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupPath = `${acmeJsonPath}.${stamp}.bak`;
    const tmpPath = path.join(
        path.dirname(acmeJsonPath),
        `.${path.basename(acmeJsonPath)}.${process.pid}.tmp`
    );
    try {
        fs.copyFileSync(acmeJsonPath, backupPath);
        fs.chmodSync(backupPath, 0o600);

        const pruned = removeAcmeCerts(acmeJson, unused);
        // Traefik refuses an acme.json that others can read, so keep 0600
        fs.writeFileSync(tmpPath, JSON.stringify(pruned, null, 2), {
            mode: 0o600
        });
        fs.renameSync(tmpPath, acmeJsonPath);
        logger.info(
            `acmePrune: removed ${unused.length} certificate(s), backup at "${backupPath}"`
        );
    } catch (err) {
        fs.rmSync(tmpPath, { force: true });
        logger.error(`acmePrune: could not update "${acmeJsonPath}": ${err}`);
    }
}
