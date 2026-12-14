import { db, orgs, siteResources, Transaction } from "@server/db";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { doCidrsOverlap, normalizeCidr } from "@server/lib/ip";

const cidrv4Schema = z.cidrv4();
const ipv4Schema = z.ipv4();

function prefixLength(cidr: string): number {
    return parseInt(cidr.split("/")[1], 10);
}

/**
 * Checks a cidr alias against the resource it belongs to: it must be an IPv4
 * range of the same size as the destination and must not overlap it.
 * Returns an error message, or null when the alias is fine.
 */
export function checkCidrAliasForDestination(
    cidrAlias: string,
    destination: string | null | undefined
): string | null {
    if (!cidrv4Schema.safeParse(cidrAlias).success) {
        return "CIDR alias must be a valid IPv4 CIDR range";
    }
    if (!destination || !cidrv4Schema.safeParse(destination).success) {
        return "A CIDR alias can only be set when the destination is an IPv4 CIDR range";
    }
    if (prefixLength(cidrAlias) !== prefixLength(destination)) {
        return `CIDR alias must be the same size as the destination (/${prefixLength(destination)})`;
    }
    if (doCidrsOverlap(cidrAlias, destination)) {
        return "CIDR alias can not overlap the destination";
    }
    return null;
}

/**
 * Ranges another site resource takes up in a client's routing table: a cidr
 * destination, a host destination IP, and a cidr alias. Gateway resources
 * route everything and are left out.
 */
function rangesUsedBy(resource: {
    mode: string;
    destination: string | null;
    cidrAlias: string | null;
}): string[] {
    const ranges: string[] = [];
    if (resource.destination) {
        if (
            resource.mode === "cidr" &&
            cidrv4Schema.safeParse(resource.destination).success
        ) {
            ranges.push(resource.destination);
        } else if (
            (resource.mode === "host" || resource.mode === "ssh") &&
            ipv4Schema.safeParse(resource.destination).success
        ) {
            ranges.push(`${resource.destination}/32`);
        }
    }
    if (
        resource.mode === "cidr" &&
        resource.cidrAlias &&
        cidrv4Schema.safeParse(resource.cidrAlias).success
    ) {
        ranges.push(resource.cidrAlias);
    }
    return ranges;
}

export type CidrAliasValidation =
    | { ok: true; cidrAlias: string }
    | { ok: false; error: string; conflict: boolean };

/**
 * Validates a cidr alias for a cidr site resource and returns it normalized
 * to its network address. Besides the checks against the destination, the
 * alias must stay clear of the org's own subnets and of every range another
 * site resource in the org uses, so clients can route it to a single site.
 */
export async function validateCidrAlias({
    orgId,
    cidrAlias,
    destination,
    siteResourceId,
    trx = db
}: {
    orgId: string;
    cidrAlias: string;
    destination: string | null | undefined;
    siteResourceId?: number;
    trx?: Transaction | typeof db;
}): Promise<CidrAliasValidation> {
    const trimmed = cidrAlias.trim();
    const shapeError = checkCidrAliasForDestination(trimmed, destination);
    if (shapeError) {
        return { ok: false, error: shapeError, conflict: false };
    }

    const normalized = normalizeCidr(trimmed);

    const [org] = await trx
        .select({ subnet: orgs.subnet, utilitySubnet: orgs.utilitySubnet })
        .from(orgs)
        .where(eq(orgs.orgId, orgId))
        .limit(1);

    for (const orgRange of [org?.subnet, org?.utilitySubnet]) {
        if (orgRange && doCidrsOverlap(normalized, orgRange)) {
            return {
                ok: false,
                error: "CIDR alias can not overlap the organization's subnet or utility subnet",
                conflict: false
            };
        }
    }

    const others = await trx
        .select({
            name: siteResources.name,
            mode: siteResources.mode,
            destination: siteResources.destination,
            cidrAlias: siteResources.cidrAlias
        })
        .from(siteResources)
        .where(
            and(
                eq(siteResources.orgId, orgId),
                siteResourceId !== undefined
                    ? ne(siteResources.siteResourceId, siteResourceId)
                    : undefined
            )
        );

    for (const other of others) {
        for (const range of rangesUsedBy(other)) {
            if (doCidrsOverlap(normalized, range)) {
                return {
                    ok: false,
                    error: `CIDR alias overlaps ${range} used by private resource "${other.name}"`,
                    conflict: true
                };
            }
        }
    }

    return { ok: true, cidrAlias: normalized };
}
