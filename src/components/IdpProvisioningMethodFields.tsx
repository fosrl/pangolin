"use client";

import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import { SwitchInput } from "@app/components/SwitchInput";
import { Alert, AlertDescription, AlertTitle } from "@app/components/ui/alert";
import { ToggleOptionCard } from "@app/components/ToggleOptionCard";
import { cn } from "@app/lib/cn";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { AlertTriangle } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { useFormContext } from "react-hook-form";

export type IdpProvisioningMethodFormValues = {
    allowManualProvisioning: boolean;
    autoProvision: boolean;
    apiIntegrationEnabled: boolean;
    directorySyncEnabled: boolean;
    directorySyncDeletions: boolean;
};

type IdpProvisioningMethodFieldsProps = {
    /** Directory sync is only offered for providers with an API integration (google/azure). */
    syncAvailable: boolean;
    /** Org IdPs need a paid tier for JIT, global IdPs don't. */
    jitPaywalled?: boolean;
    /** Shown on the directory sync option while it's off because the API integration is off. */
    syncNeedsApiHint?: ReactNode;
    /** More directory sync settings or actions, shown under it while it's on. */
    syncExtra?: ReactNode;
    /**
     * Sync is saved as on but the org's plan (org IdPs) or the license (global
     * IdPs) doesn't include it: the sync job skips it without changing anything.
     */
    syncPaused?: "plan" | "license";
    /** A warning about directory sync, shown above the options (e.g. migrate the identifier first). */
    syncWarning?: ReactNode;
    /**
     * Sync can't be turned on: the IdP still identifies users by email and must
     * be migrated first (`syncWarning` says so). It can still be turned off.
     */
    syncBlocked?: boolean;
};

/** Manual, JIT and sync, one option card each: switch on, then configure. */
// Must be rendered inside the `<Form>` of a form with `IdpProvisioningMethodFormValues` fields.
export default function IdpProvisioningMethodFields({
    syncAvailable,
    jitPaywalled = true,
    syncNeedsApiHint,
    syncExtra,
    syncPaused,
    syncWarning,
    syncBlocked = false
}: IdpProvisioningMethodFieldsProps) {
    const t = useTranslations();
    const { isPaidUser } = usePaidStatus();
    const form = useFormContext<IdpProvisioningMethodFormValues>();

    const apiIntegrationEnabled = form.watch("apiIntegrationEnabled");
    const directorySyncEnabled = form.watch("directorySyncEnabled");
    // the paid-plan alert is shown by the API integration section, which sync requires.
    // Without the plan sync can't be turned on, but it can still be turned off after a downgrade
    const syncPaywalled =
        !isPaidUser(tierMatrix.idpAPIIntegration) && !directorySyncEnabled;
    const syncDisabled =
        !apiIntegrationEnabled ||
        syncPaywalled ||
        (syncBlocked && !directorySyncEnabled);

    return (
        <div className="space-y-3">
            {jitPaywalled && (
                <PaidFeaturesAlert tiers={tierMatrix.autoProvisioning} />
            )}

            {syncAvailable && syncPaused && (
                <Alert variant="warning">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertTitle>{t("idpDirectorySyncPausedTitle")}</AlertTitle>
                    <AlertDescription>
                        {syncPaused === "license"
                            ? t("idpDirectorySyncPausedLicense")
                            : t("idpDirectorySyncPausedPlan")}
                    </AlertDescription>
                </Alert>
            )}

            {syncAvailable && syncWarning}

            {/* one row, a column per option (stacked on small screens), equal heights */}
            <div
                className={cn(
                    "grid gap-3",
                    syncAvailable ? "md:grid-cols-3" : "md:grid-cols-2"
                )}
            >
                <ToggleOptionCard
                    id="manual-provisioning-toggle"
                    title={t("idpProvisioningManual")}
                    description={t("idpProvisioningManualDescription")}
                    checked={form.watch("allowManualProvisioning")}
                    onCheckedChange={(checked) =>
                        form.setValue("allowManualProvisioning", checked)
                    }
                />

                <ToggleOptionCard
                    id="auto-provision-toggle"
                    title={t("idpProvisioningJit")}
                    description={t("idpProvisioningJitDescription")}
                    checked={form.watch("autoProvision")}
                    onCheckedChange={(checked) =>
                        form.setValue("autoProvision", checked)
                    }
                    disabled={
                        jitPaywalled && !isPaidUser(tierMatrix.autoProvisioning)
                    }
                />

                {syncAvailable && (
                    <ToggleOptionCard
                        id="directory-sync-toggle"
                        title={t("idpDirectorySync")}
                        description={
                            apiIntegrationEnabled ? (
                                syncBlocked && !directorySyncEnabled ? (
                                    <div className="space-y-1">
                                        <p>
                                            {t("idpDirectorySyncDescription")}
                                        </p>
                                        <p>
                                            {t(
                                                "idpDirectorySyncRequiresMigration"
                                            )}
                                        </p>
                                    </div>
                                ) : (
                                    t("idpDirectorySyncDescription")
                                )
                            ) : (
                                // what it does, then why it can't be turned on yet
                                <div className="space-y-1">
                                    <p>{t("idpDirectorySyncDescription")}</p>
                                    <p>
                                        {syncNeedsApiHint ??
                                            t(
                                                "idpDirectorySyncRequiresApiIntegration"
                                            )}
                                    </p>
                                </div>
                            )
                        }
                        checked={directorySyncEnabled}
                        onCheckedChange={(checked) =>
                            form.setValue("directorySyncEnabled", checked)
                        }
                        disabled={syncDisabled}
                    >
                        <SwitchInput
                            id="directory-sync-deletions-toggle"
                            label={t("idpDirectorySyncDeletions")}
                            description={t(
                                "idpDirectorySyncDeletionsDescription"
                            )}
                            checked={form.watch("directorySyncDeletions")}
                            onCheckedChange={(checked) =>
                                form.setValue("directorySyncDeletions", checked)
                            }
                            disabled={syncDisabled}
                        />
                        {syncExtra}
                    </ToggleOptionCard>
                )}
            </div>
        </div>
    );
}
