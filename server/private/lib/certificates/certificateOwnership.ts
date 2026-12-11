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

import { build } from "@server/build";
import {
    db,
    certificates,
    domainNamespaces,
    domains,
    orgDomains
} from "@server/db";
import { and, eq, exists, isNull, or, sql, SQL } from "drizzle-orm";

/**
 * True when the cert's domain is linked to at least one org, or is a
 * namespace domain. Namespace domains (tunneled.to and the like) carry the
 * shared wildcard certs every org's resources use, so they are the only
 * domains that need no org of their own.
 */
const certificateHasOwner = or(
    exists(
        db
            .select({ one: sql`1` })
            .from(orgDomains)
            .where(eq(orgDomains.domainId, certificates.domainId))
    ),
    exists(
        db
            .select({ one: sql`1` })
            .from(domainNamespaces)
            .where(eq(domainNamespaces.domainId, certificates.domainId))
    )
)!;

/**
 * Which certs may be issued or renewed. Needs `domains` left-joined on the
 * cert's domainId.
 *
 * On SaaS the domain must be verified and owned: an orphaned cert (its org
 * was deleted, or it has no domain row) is never issued. Elsewhere a cert
 * with no domain row, such as one imported from acme.json, has nothing to
 * verify and is issued as before.
 */
export function issuableCertificateCondition(): SQL {
    const domainVerified = and(
        eq(domains.verified, true),
        eq(domains.failed, false)
    )!;

    if (build === "saas") {
        return and(domainVerified, certificateHasOwner)!;
    }

    return or(isNull(certificates.domainId), domainVerified)!;
}
