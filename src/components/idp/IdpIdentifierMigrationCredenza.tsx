"use client";

import {
    Credenza,
    CredenzaBody,
    CredenzaClose,
    CredenzaContent,
    CredenzaDescription,
    CredenzaFooter,
    CredenzaHeader,
    CredenzaTitle
} from "@app/components/Credenza";
import IdpIdentifierMigrationUserTable from "@app/components/idp/IdpIdentifierMigrationUserTable";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import { Alert, AlertDescription, AlertTitle } from "@app/components/ui/alert";
import { Button } from "@app/components/ui/button";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { useIdpContext } from "@app/hooks/useIdpContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import {
    idpIdentifierMigrationQueries,
    type IdpIdentifierMigrationNotListed,
    type IdpIdentifierMigrationResponse
} from "@app/lib/queries";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AxiosResponse } from "axios";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

type IdpIdentifierMigrationCredenzaProps = {
    open: boolean;
    setOpen: (open: boolean) => void;
};

/**
 * Moves the users of a Google or Azure IdP created before 1.28 from their email
 * to the provider's permanent user ID. Explains what happens, shows what would
 * happen to every user (a dry run), then migrates on confirm.
 */
export default function IdpIdentifierMigrationCredenza({
    open,
    setOpen
}: IdpIdentifierMigrationCredenzaProps) {
    const t = useTranslations();
    const router = useRouter();
    const { env } = useEnvContext();
    const api = createApiClient({ env });
    const queryClient = useQueryClient();
    const { variant, apiBase, settingsPath } = useIdpContext();
    const { isPaidUser } = usePaidStatus();
    const [migrating, setMigrating] = useState(false);

    const provider = variant === "azure" ? "Azure" : "Google";
    const entitled = isPaidUser(tierMatrix.idpAPIIntegration);

    const previewQuery = idpIdentifierMigrationQueries.preview({ apiBase });
    const preview = useQuery({ ...previewQuery, enabled: open && entitled });
    const plan = preview.isFetching ? undefined : preview.data;

    // the next opening reads the directory again
    function onOpenChange(nextOpen: boolean) {
        if (!nextOpen) {
            queryClient.removeQueries({ queryKey: previewQuery.queryKey });
        }
        setOpen(nextOpen);
    }

    async function migrate() {
        setMigrating(true);
        try {
            const res = await api.post<
                AxiosResponse<IdpIdentifierMigrationResponse>
            >(`${apiBase}/identifier-migration`, {});
            const result = res.data.data.result;
            if (result.status === "directoryError") {
                // the directory failed since the preview: nothing was changed
                toast({
                    title: t("idpIdentifierMigrationDirectoryErrorTitle", {
                        provider
                    }),
                    description: result.message,
                    variant: "destructive"
                });
                return;
            }
            if (result.status === "applied") {
                toast({
                    title: t("idpIdentifierMigrationSuccess"),
                    description: t("idpIdentifierMigrationSuccessDescription", {
                        count: result.counts.migrate
                    })
                });
            }
            onOpenChange(false);
            // reloads the IdP: the banner goes away and the OAuth tab shows the new path
            router.refresh();
        } catch (e) {
            toast({
                title: t("error"),
                description: formatAxiosError(e),
                variant: "destructive"
            });
        } finally {
            setMigrating(false);
        }
    }

    const canMigrate = plan?.status === "ready";
    const listedUsers = plan?.status === "ready" ? plan.users : [];

    return (
        <Credenza open={open} onOpenChange={onOpenChange}>
            <CredenzaContent className="max-w-4xl sm:w-full">
                <CredenzaHeader>
                    <CredenzaTitle>
                        {t("idpIdentifierMigrationTitle")}
                    </CredenzaTitle>
                    <CredenzaDescription>
                        {t("idpIdentifierMigrationDescription", { provider })}
                    </CredenzaDescription>
                </CredenzaHeader>
                <CredenzaBody className="min-w-0 space-y-4">
                    <div className="space-y-2 text-sm">
                        <p className="font-medium">
                            {t("idpIdentifierMigrationWhatHappensTitle")}
                        </p>
                        <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                            <li>
                                {t("idpIdentifierMigrationWhatHappensLinked")}
                            </li>
                            <li>
                                {t("idpIdentifierMigrationWhatHappensFuture")}
                            </li>
                            <li>
                                {t("idpIdentifierMigrationWhatHappensOneTime")}
                            </li>
                        </ul>
                    </div>

                    {!entitled && (
                        <PaidFeaturesAlert
                            tiers={tierMatrix.idpAPIIntegration}
                        />
                    )}

                    {preview.isFetching && (
                        <div
                            role="status"
                            className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground"
                        >
                            <Loader2 className="size-4 animate-spin" />
                            {t("idpIdentifierMigrationLoading")}
                        </div>
                    )}

                    {preview.error && !preview.isFetching && (
                        <Alert variant="destructive">
                            <AlertDescription>
                                {formatAxiosError(preview.error)}
                            </AlertDescription>
                        </Alert>
                    )}

                    {plan?.status === "directoryError" && (
                        <Alert variant="destructive">
                            <AlertTitle>
                                {t(
                                    "idpIdentifierMigrationDirectoryErrorTitle",
                                    {
                                        provider
                                    }
                                )}
                            </AlertTitle>
                            <AlertDescription className="space-y-3">
                                <p>
                                    {t(
                                        "idpIdentifierMigrationDirectoryErrorDescription"
                                    )}
                                </p>
                                <p className="break-words font-mono text-xs">
                                    {plan.message}
                                </p>
                                <Button variant="outline" size="sm" asChild>
                                    <Link
                                        href={`${settingsPath}/integration`}
                                        onClick={() => onOpenChange(false)}
                                    >
                                        {t(
                                            "idpIdentifierMigrationCheckIntegration"
                                        )}
                                    </Link>
                                </Button>
                            </AlertDescription>
                        </Alert>
                    )}

                    {plan?.status === "notNeeded" && (
                        <p className="text-sm text-muted-foreground">
                            {t("idpIdentifierMigrationNotNeeded")}
                        </p>
                    )}

                    {plan?.status === "needsApiIntegration" && (
                        <Alert variant="warning">
                            <AlertTitle>
                                {t("idpIdentifierMigrationNeedsApiTitle")}
                            </AlertTitle>
                            <AlertDescription className="space-y-3">
                                <p>
                                    {t(
                                        "idpIdentifierMigrationNeedsApiDescription",
                                        {
                                            count: plan.counts.total,
                                            provider
                                        }
                                    )}
                                </p>
                                <Button variant="outline" size="sm" asChild>
                                    <Link
                                        href={`${settingsPath}/integration`}
                                        onClick={() => onOpenChange(false)}
                                    >
                                        {t("idpIdentifierMigrationSetUpApi")}
                                    </Link>
                                </Button>
                            </AlertDescription>
                        </Alert>
                    )}

                    {plan?.status === "ready" &&
                        plan.counts.total === 0 &&
                        !plan.notListed && (
                            <p className="text-sm text-muted-foreground">
                                {t("idpIdentifierMigrationNoUsers")}
                            </p>
                        )}

                    {plan?.status === "ready" &&
                        (plan.counts.total > 0 || plan.notListed) && (
                            <>
                                {plan.counts.total === 0 ? (
                                    // org IdP shared with other orgs, none of whose users are here
                                    <p className="text-sm text-muted-foreground">
                                        {t("idpIdentifierMigrationNoOrgUsers")}
                                    </p>
                                ) : (
                                    <div className="space-y-1 text-sm">
                                        <p className="font-medium">
                                            {t(
                                                "idpIdentifierMigrationSummary",
                                                {
                                                    migrate:
                                                        plan.counts.migrate,
                                                    total: plan.counts.total
                                                }
                                            )}
                                        </p>
                                        {plan.counts.notFound === 0 &&
                                            plan.counts.conflicts === 0 && (
                                                <p className="text-muted-foreground">
                                                    {t(
                                                        "idpIdentifierMigrationAllFound"
                                                    )}
                                                </p>
                                            )}
                                    </div>
                                )}

                                {plan.notListed && (
                                    <NotListedAccounts
                                        notListed={plan.notListed}
                                    />
                                )}

                                {plan.counts.notFound > 0 && (
                                    <Alert variant="warning">
                                        <AlertTitle>
                                            {t(
                                                "idpIdentifierMigrationNotFoundTitle",
                                                { count: plan.counts.notFound }
                                            )}
                                        </AlertTitle>
                                        <AlertDescription>
                                            {t(
                                                "idpIdentifierMigrationNotFoundDescription"
                                            )}
                                        </AlertDescription>
                                    </Alert>
                                )}

                                {plan.counts.conflicts > 0 && (
                                    <Alert variant="warning">
                                        <AlertTitle>
                                            {t(
                                                "idpIdentifierMigrationConflictsTitle",
                                                { count: plan.counts.conflicts }
                                            )}
                                        </AlertTitle>
                                        <AlertDescription>
                                            {t(
                                                "idpIdentifierMigrationConflictsDescription"
                                            )}
                                        </AlertDescription>
                                    </Alert>
                                )}

                                {listedUsers.length > 0 && (
                                    <IdpIdentifierMigrationUserTable
                                        users={listedUsers}
                                    />
                                )}

                                {plan.truncated && (
                                    <p className="text-sm text-muted-foreground">
                                        {t("idpIdentifierMigrationTruncated", {
                                            count: listedUsers.length
                                        })}
                                    </p>
                                )}
                            </>
                        )}
                </CredenzaBody>
                <CredenzaFooter>
                    <CredenzaClose asChild>
                        <Button variant="outline">{t("cancel")}</Button>
                    </CredenzaClose>
                    <Button
                        onClick={migrate}
                        loading={migrating}
                        disabled={!canMigrate || migrating}
                    >
                        {t("idpIdentifierMigrationConfirm")}
                    </Button>
                </CredenzaFooter>
            </CredenzaContent>
        </Credenza>
    );
}

/**
 * Org IdPs: the accounts the org admin can't see but the migration also
 * changes. Only counts: who they are stays with their own org.
 */
function NotListedAccounts({
    notListed
}: {
    notListed: IdpIdentifierMigrationNotListed;
}) {
    const t = useTranslations();
    const { counts, otherOrgCount } = notListed;
    const skipped = counts.notFound + counts.conflicts;
    const outcome =
        skipped === 0
            ? t("idpIdentifierMigrationNotListedAllMigrate")
            : t("idpIdentifierMigrationNotListedOutcome", {
                  migrate: counts.migrate,
                  skipped
              });

    if (otherOrgCount === 0) {
        // leftover accounts in no org: worth knowing, not a warning
        return (
            <p className="text-sm text-muted-foreground">
                {t("idpIdentifierMigrationNotListedDescription", {
                    count: counts.total
                })}{" "}
                {outcome}
            </p>
        );
    }

    return (
        <Alert variant={skipped > 0 ? "warning" : "info"}>
            <AlertTitle>
                {t("idpIdentifierMigrationSharedTitle", {
                    count: otherOrgCount
                })}
            </AlertTitle>
            <AlertDescription>
                {t("idpIdentifierMigrationSharedDescription", {
                    count: counts.total
                })}{" "}
                {outcome}
            </AlertDescription>
        </Alert>
    );
}
