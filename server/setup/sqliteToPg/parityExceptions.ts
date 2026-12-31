// Every known difference between the PostgreSQL and the SQLite schema. Remove
// an entry once the schemas agree; the parity test fails on stale entries.
import type { Difference } from "./types";

export const PARITY_EXCEPTIONS: (Difference & { reason: string })[] = [
    {
        kind: "tableOnlyPg",
        table: "clientPostureSnapshots",
        reason: "Only the PostgreSQL schema declares this table, so SQLite holds no rows for it."
    },
    {
        kind: "tableOnlySqlite",
        table: "userDomains",
        reason: "Only the SQLite schema declares this table, so PostgreSQL has no target for its rows."
    },
    {
        kind: "columnOnlyPg",
        table: "clients",
        column: "maxConnections",
        reason: "SQLite has no value to copy, so the PostgreSQL column stays empty."
    },
    {
        kind: "columnOnlyPg",
        table: "webauthnCredentials",
        column: "securityKeyName",
        reason: "SQLite has no value to copy, so the PostgreSQL column stays empty."
    },
    {
        kind: "columnOnlySqlite",
        table: "sites",
        column: "networkId",
        reason: "PostgreSQL has no column to receive the value."
    },
    {
        kind: "foreignKeyOnlySqlite",
        table: "sites",
        column: "networkId",
        detail: "references networks (networkId)",
        reason: "It belongs to the column that only SQLite has."
    },
    {
        kind: "notNull",
        table: "approvals",
        column: "userId",
        detail: "only in pg",
        reason: "SQLite accepts approvals without a user, which PostgreSQL rejects."
    },
    {
        kind: "primaryKey",
        table: "clientSitesAssociationsCache",
        detail: "pg (clientId, siteId), sqlite ()",
        reason: "Only PostgreSQL forbids duplicate rows in this cache table."
    },
    {
        kind: "primaryKey",
        table: "clientSiteResourcesAssociationsCache",
        detail: "pg (clientId, siteResourceId), sqlite ()",
        reason: "Only PostgreSQL forbids duplicate rows in this cache table."
    },
    {
        kind: "autoIncrement",
        table: "resourcePolicies",
        column: "resourcePolicyId",
        detail: "only in pg",
        reason: "The SQLite column lacks AUTOINCREMENT, so SQLite may reuse a deleted highest id."
    }
];
