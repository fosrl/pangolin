import { securityKeys, users } from "@server/db";
import { sql } from "drizzle-orm";

/**
 * Whether a user has a second factor that satisfies an org's two-factor
 * requirement: an authenticator app, or a security key asked for after the
 * password. Matches `hasStrongMfa`.
 */
export const strongMfaCondition = sql<boolean>`(${users.twoFactorEnabled} OR (${users.securityKeyMfaEnabled} AND EXISTS (SELECT 1 FROM ${securityKeys} WHERE ${securityKeys.userId} = ${users.userId})))`;

/** The same as a selectable column, for user lists. */
export const strongMfaColumn = strongMfaCondition
    .mapWith(Boolean)
    .as("strongMfaEnabled");
