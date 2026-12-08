export type DuplicateIdpUserRow = {
    idpId: number | string;
    idpName: string | null;
    username: string;
    count: number | string;
};

/** The query both setup scripts run, before changing anything. */
export const DUPLICATE_IDP_USERS_QUERY = `
    SELECT "u"."idpId" AS "idpId", "i"."name" AS "idpName",
           "u"."username" AS "username", count(*) AS "count"
    FROM "user" "u"
    LEFT JOIN "idp" "i" ON "i"."idpId" = "u"."idpId"
    WHERE "u"."idpId" IS NOT NULL
    GROUP BY "u"."idpId", "i"."name", "u"."username"
    HAVING count(*) > 1
    ORDER BY "u"."idpId", "u"."username"
`;

const MAX_LISTED = 20;

/**
 * A plain `Error` on purpose: the migration runners treat unique-constraint
 * database errors as "already ran" and skip the migration.
 */
export function duplicateIdpUsersError(
    version: string,
    rows: DuplicateIdpUserRow[]
): Error {
    const listed = rows
        .slice(0, MAX_LISTED)
        .map(
            (r) =>
                `  - IdP ${r.idpId}${r.idpName ? ` "${r.idpName}"` : ""}, username "${r.username}": ${r.count} accounts`
        );
    if (rows.length > MAX_LISTED) {
        listed.push(`  ...and ${rows.length - MAX_LISTED} more`);
    }

    return new Error(
        [
            "",
            "================================================================",
            `Pangolin ${version} cannot upgrade this database yet.`,
            "",
            "Some identity provider users exist more than once. This version adds a",
            "unique index on (identity provider, username) and can't create it until",
            "each user has a single account. Nothing has been changed.",
            "",
            `${rows.length} duplicated user(s):`,
            ...listed,
            "",
            "To fix it, while this container is running (use your container's name):",
            "",
            "  1. See the accounts and which one is suggested to keep:",
            "       docker exec -it pangolin pangctl duplicate-users list",
            "  2. Merge them (moves memberships, roles and access to the kept",
            "     account, then deletes the others):",
            "       docker exec -it pangolin pangctl duplicate-users merge --all",
            "     or one at a time:",
            "       docker exec -it pangolin pangctl duplicate-users merge --keep <id> --remove <id>",
            "  3. Restart Pangolin to run the upgrade again:",
            "       docker restart pangolin",
            "",
            "================================================================",
            ""
        ].join("\n")
    );
}
