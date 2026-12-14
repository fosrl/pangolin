"use client";

import CopyToClipboard from "@app/components/CopyToClipboard";
import { Badge } from "@app/components/ui/badge";
import { useIdpContext } from "@app/hooks/useIdpContext";
import type {
    IdpIdentifierMigrationMembership,
    IdpIdentifierMigrationRelatedAccount,
    IdpIdentifierMigrationUser
} from "@app/lib/queries";
import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";

type VisibleRelatedAccount = Exclude<
    IdpIdentifierMigrationRelatedAccount,
    { hidden: true }
>;

function isVisible(
    account: IdpIdentifierMigrationRelatedAccount
): account is VisibleRelatedAccount {
    return !("hidden" in account);
}

function accountLabel(account: {
    email: string | null;
    username: string;
}): string {
    return account.email ?? account.username;
}

/**
 * The expanded row of the identifier migration preview: what happens to one
 * account and why, so an admin can check it before migrating.
 */
export default function IdpIdentifierMigrationUserDetail({
    user
}: {
    user: IdpIdentifierMigrationUser;
}) {
    const t = useTranslations();
    const { variant, orgId } = useIdpContext();
    const provider = variant === "azure" ? "Azure" : "Google";

    const person = user.directoryPeople[0];
    const personLabel =
        person?.name ?? person?.email ?? t("idpIdentifierMigrationThisPerson");
    const visibleRelated = user.relatedAccounts.filter(isVisible);
    // the account that migrates in place of this one, if any
    const migratingRelated = visibleRelated.find((a) => a.status === "migrate");
    const compareWith =
        user.status === "duplicate"
            ? (migratingRelated ?? visibleRelated[0])
            : undefined;

    const userHref = orgId
        ? `/${orgId}/settings/access/users/${user.userId}`
        : `/admin/users/${user.userId}`;

    return (
        <div className="space-y-4 text-sm">
            <BeforeAfter user={user} provider={provider} />

            <p className="text-muted-foreground">
                <Explanation
                    user={user}
                    provider={provider}
                    personLabel={personLabel}
                    migratingRelated={migratingRelated}
                    hasHiddenRelated={
                        visibleRelated.length < user.relatedAccounts.length
                    }
                />
            </p>

            {user.directoryPeople.length > 0 && (
                <section className="space-y-2">
                    <p className="font-medium">
                        {t("idpIdentifierMigrationInDirectory", { provider })}
                    </p>
                    <ul className="space-y-1">
                        {user.directoryPeople.map((p) => (
                            <li
                                key={p.id}
                                className="flex flex-wrap items-center gap-2"
                            >
                                <span>{p.name ?? p.email ?? p.id}</span>
                                {p.name && p.email && (
                                    <span className="text-muted-foreground">
                                        {p.email}
                                    </span>
                                )}
                                <Badge
                                    variant={p.enabled ? "secondary" : "yellow"}
                                >
                                    {p.enabled
                                        ? t("idpIdentifierMigrationActive")
                                        : t("idpIdentifierMigrationSuspended")}
                                </Badge>
                            </li>
                        ))}
                    </ul>
                    {user.match && user.status !== "ambiguous" && (
                        <p className="text-muted-foreground">
                            {user.match.by === "primaryEmail"
                                ? t("idpIdentifierMigrationMatchedPrimary")
                                : t("idpIdentifierMigrationMatchedAlias", {
                                      address: user.match.address
                                  })}
                        </p>
                    )}
                </section>
            )}

            <section className="space-y-2">
                <p className="font-medium">
                    {compareWith
                        ? t("idpIdentifierMigrationAccessCompared")
                        : t("idpIdentifierMigrationAccess")}
                </p>
                {compareWith && isVisible(compareWith) ? (
                    <AccessComparison
                        mine={user.memberships}
                        other={compareWith}
                    />
                ) : (
                    <MembershipList memberships={user.memberships} />
                )}
            </section>

            <Link
                href={userHref}
                className="inline-block text-primary hover:underline"
            >
                {t("idpIdentifierMigrationOpenUser")}
            </Link>
        </div>
    );
}

/** How the account is recognized today, and after the migration. */
function BeforeAfter({
    user,
    provider
}: {
    user: IdpIdentifierMigrationUser;
    provider: string;
}) {
    const t = useTranslations();
    const migrates = user.status === "migrate" && user.newUsername;

    return (
        <div className="grid gap-3 rounded-md border p-3 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
            <div className="min-w-0 space-y-1">
                <p className="text-xs text-muted-foreground">
                    {t("idpIdentifierMigrationRecognizedToday")}
                </p>
                <p className="truncate font-medium">{user.username}</p>
            </div>
            <ArrowRight className="hidden size-4 text-muted-foreground sm:block" />
            <div className="min-w-0 space-y-1">
                <p className="text-xs text-muted-foreground">
                    {t("idpIdentifierMigrationRecognizedAfter")}
                </p>
                {migrates ? (
                    <div className="space-y-0.5">
                        <p className="text-xs text-muted-foreground">
                            {t("idpIdentifierMigrationProviderId", {
                                provider
                            })}
                        </p>
                        <CopyToClipboard text={user.newUsername!} />
                    </div>
                ) : (
                    <p className="font-medium">
                        {t("idpIdentifierMigrationNoLongerSignIn")}
                    </p>
                )}
            </div>
        </div>
    );
}

function Explanation({
    user,
    provider,
    personLabel,
    migratingRelated,
    hasHiddenRelated
}: {
    user: IdpIdentifierMigrationUser;
    provider: string;
    personLabel: string;
    migratingRelated: VisibleRelatedAccount | undefined;
    hasHiddenRelated: boolean;
}) {
    const t = useTranslations();
    switch (user.status) {
        case "migrate":
            return t("idpIdentifierMigrationExplainMigrate", { provider });
        case "notFound":
            return t("idpIdentifierMigrationExplainNotFound", {
                provider,
                address: user.username
            });
        case "ambiguous":
            return t("idpIdentifierMigrationExplainAmbiguous", {
                address: user.username
            });
        case "taken":
            return t("idpIdentifierMigrationExplainTaken", { provider });
        case "duplicate":
            if (migratingRelated) {
                return t("idpIdentifierMigrationExplainDuplicate", {
                    person: personLabel,
                    account: accountLabel(migratingRelated)
                });
            }
            return hasHiddenRelated
                ? t("idpIdentifierMigrationExplainDuplicateElsewhere", {
                      person: personLabel
                  })
                : t("idpIdentifierMigrationExplainDuplicateUnclear", {
                      person: personLabel
                  });
    }
}

function RoleBadges({
    roles,
    highlight = []
}: {
    roles: string[];
    /** Roles shown as differences. */
    highlight?: string[];
}) {
    const t = useTranslations();
    if (roles.length === 0) {
        return (
            <span className="text-muted-foreground">
                {t("idpIdentifierMigrationNoRoles")}
            </span>
        );
    }
    return (
        <div className="flex flex-wrap gap-1">
            {roles.map((role) => (
                <Badge
                    key={role}
                    variant={highlight.includes(role) ? "yellow" : "secondary"}
                >
                    {role}
                </Badge>
            ))}
        </div>
    );
}

function MembershipList({
    memberships
}: {
    memberships: IdpIdentifierMigrationMembership[];
}) {
    const t = useTranslations();
    if (memberships.length === 0) {
        return (
            <p className="text-muted-foreground">
                {t("idpIdentifierMigrationNoOrgs")}
            </p>
        );
    }
    return (
        <ul className="space-y-1.5">
            {memberships.map((m) => (
                <li key={m.orgId} className="flex flex-wrap items-center gap-2">
                    <span>{m.orgName}</span>
                    <RoleBadges roles={m.roles} />
                </li>
            ))}
        </ul>
    );
}

/**
 * An extra account next to the account that migrates instead. What only the
 * extra account has is highlighted: that's what the admin may want to give
 * the other account before removing this one.
 */
function AccessComparison({
    mine,
    other
}: {
    mine: IdpIdentifierMigrationMembership[];
    other: VisibleRelatedAccount;
}) {
    const t = useTranslations();
    const orgIds = [
        ...new Set([...mine, ...other.memberships].map((m) => m.orgId))
    ];
    const byOrg = (list: IdpIdentifierMigrationMembership[], orgId: string) =>
        list.find((m) => m.orgId === orgId);
    let onlyHereCount = 0;

    const rows = orgIds.map((orgId) => {
        const here = byOrg(mine, orgId);
        const there = byOrg(other.memberships, orgId);
        const onlyHere = (here?.roles ?? []).filter(
            (role) => !(there?.roles ?? []).includes(role)
        );
        onlyHereCount += onlyHere.length + (here && !there ? 1 : 0);
        return {
            orgId,
            orgName: here?.orgName ?? there!.orgName,
            here,
            there,
            onlyHere
        };
    });

    if (rows.length === 0) {
        return (
            <p className="text-muted-foreground">
                {t("idpIdentifierMigrationNoOrgsEither")}
            </p>
        );
    }

    return (
        <div className="space-y-2">
            <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-sm">
                    <thead className="bg-muted/50 text-xs text-muted-foreground">
                        <tr>
                            <th className="px-3 py-2 text-left font-medium">
                                {t("idpIdentifierMigrationOrg")}
                            </th>
                            <th className="px-3 py-2 text-left font-medium">
                                {t("idpIdentifierMigrationThisAccount")}
                            </th>
                            <th className="px-3 py-2 text-left font-medium">
                                {other.status === "migrate"
                                    ? t(
                                          "idpIdentifierMigrationMigratingAccount",
                                          {
                                              account: accountLabel(other)
                                          }
                                      )
                                    : accountLabel(other)}
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row) => (
                            <tr key={row.orgId} className="border-t">
                                <td className="px-3 py-2">{row.orgName}</td>
                                <td className="px-3 py-2">
                                    {row.here ? (
                                        <RoleBadges
                                            roles={row.here.roles}
                                            highlight={row.onlyHere}
                                        />
                                    ) : (
                                        <span className="text-muted-foreground">
                                            {t(
                                                "idpIdentifierMigrationNotMember"
                                            )}
                                        </span>
                                    )}
                                </td>
                                <td className="px-3 py-2">
                                    {row.there ? (
                                        <RoleBadges roles={row.there.roles} />
                                    ) : (
                                        <span className="text-muted-foreground">
                                            {t(
                                                "idpIdentifierMigrationNotMember"
                                            )}
                                        </span>
                                    )}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <p className="text-muted-foreground">
                {onlyHereCount > 0
                    ? t("idpIdentifierMigrationOnlyHereHint")
                    : t("idpIdentifierMigrationNothingOnlyHere")}
            </p>
        </div>
    );
}
