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

import { certificates, db, driver, primaryDb, resources } from "@server/db";
import {
    and,
    eq,
    exists,
    gt,
    isNotNull,
    isNull,
    or,
    sql,
    type SQL
} from "drizzle-orm";
import { readRowsIfChanged } from "@server/lib/changedRead";
import { parkedResourceCondition } from "@server/lib/traefik/parkedResources";

// How long a poll reuses the last answer. The query itself is not free for
// the database, and a change that matters comes with an update signal.
const REUSE_MS = 60 * 1000;
let last: { domains: string[]; readAt: number } | null = null;

/**
 * Hosts of resources that no exit node routes yet (no enabled target on a
 * site attached to an exit node) but that already have a valid certificate.
 *
 * DNS still answers for these names, so without their certificate a visitor
 * hits whichever node DNS picked and gets a TLS error instead of the node's
 * 404 page. Every exit node loads them into its certificate store, which is
 * all the catch-all router needs to serve that page. Once a site connects,
 * the resource is routed as usual and drops off this list.
 *
 * Domains without a valid certificate are left out, since the certificate
 * monitor re-fetches every cycle for a domain it has no certificate for.
 */
export async function queryParkedCertDomains(
    dbh: typeof db = db
): Promise<string[]> {
    const rows = await readRowsIfChanged(
        "parkedCertDomains",
        dbh,
        { fullDomain: resources.fullDomain },
        (columns) =>
            dbh
                .select(columns)
                .from(resources)
                .where(
                    and(parkedResourceCondition(dbh), hasValidCertificate(dbh))
                ),
        sql`${resources.fullDomain}`
    );
    return [...new Set(rows.map((row) => row.fullDomain!))];
}

/**
 * Whether resources.fullDomain has a valid certificate, by the same rules as
 * TraefikConfigManager's local coverage check, so a domain on the list never
 * makes the monitor re-fetch on every cycle: an exact certificate for the
 * name, or a wildcard certificate (stored with or without the leading "*.")
 * for the name itself, for "*.name", or for the parent of a single-label
 * subdomain.
 *
 * Done in the database rather than by looking the names up from here: there
 * are thousands, and every exit node asks after every update signal.
 */
function hasValidCertificate(dbh: typeof db): SQL {
    const full = resources.fullDomain;
    // Same arguments, different name
    const position = sql.raw(driver === "pg" ? "strpos" : "instr");
    const name = sql`case when ${full} like '*.%' then substr(${full}, 3) else ${full} end`;
    const parent = sql`case when ${full} not like '*.%' and ${position}(${full}, '.') > 1 then substr(${full}, ${position}(${full}, '.') + 1) end`;
    const wildcardNames = sql`(${name}, '*.' || ${name}, ${parent}, '*.' || ${parent})`;

    return exists(
        dbh
            .select({ one: sql`1` })
            .from(certificates)
            .where(
                and(
                    eq(certificates.status, "valid"),
                    isNotNull(certificates.certFile),
                    isNotNull(certificates.keyFile),
                    or(
                        isNull(certificates.expiresAt),
                        gt(
                            certificates.expiresAt,
                            Math.floor(Date.now() / 1000)
                        )
                    ),
                    or(
                        and(
                            eq(certificates.domain, full),
                            sql`${certificates.wildcard} is not true`
                        ),
                        and(
                            sql`${certificates.domain} in ${wildcardNames}`,
                            eq(certificates.wildcard, true)
                        )
                    )
                )
            )
    );
}

/**
 * queryParkedCertDomains, reused for a minute.
 *
 * With fresh, always asks, and asks the primary. The certificate monitor
 * wants this after an update signal, which can arrive right after the write
 * that put a domain on the list (a certificate issued, a target removed).
 *
 * The list holds every parked domain in the fleet, so it isn't shared through
 * Redis: moving it there and back costs more than asking the database, which
 * only sends it when it changed.
 */
export async function getParkedCertDomains(
    options: { fresh?: boolean } = {}
): Promise<Set<string>> {
    if (options.fresh || !last || Date.now() - last.readAt > REUSE_MS) {
        const domains = await queryParkedCertDomains(
            options.fresh ? primaryDb : db
        );
        last = { domains, readAt: Date.now() };
    }
    return new Set(last.domains);
}
