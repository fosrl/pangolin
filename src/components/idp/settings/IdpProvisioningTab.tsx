"use client";

import LearnMoreLink from "@app/components/LearnMoreLink";
import { useIdpApiIntegrationPaywalled } from "@app/components/idp/IdpPaywall";

import IdpLinkedMappingsFields from "@app/components/IdpLinkedMappingsFields";
import IdpProvisioningMethodFields from "@app/components/IdpProvisioningMethodFields";
import IdpSyncNowDialog from "@app/components/IdpSyncNowDialog";
import IdpSyncRemovalsPausedAlert from "@app/components/IdpSyncRemovalsPausedAlert";
import IdpIdentifierMigrationCredenza from "@app/components/idp/IdpIdentifierMigrationCredenza";
import { Alert, AlertDescription, AlertTitle } from "@app/components/ui/alert";
import { usesLegacyIdentifier } from "@app/lib/idpApiConfig";
import IdpUserProvisioningFields from "@app/components/IdpUserProvisioningFields";
import type { RoleMappingRoleOption } from "@app/components/RoleMappingConfigFields";
import {
    SettingsContainer,
    SettingsFormCell,
    SettingsFormGrid,
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionFooter,
    SettingsSectionHeader,
    SettingsSectionTitle,
    SettingsSubsectionDescription,
    SettingsSubsectionHeader,
    SettingsSubsectionTitle
} from "@app/components/Settings";
import { Timestamp } from "@app/components/Timestamp";
import { Button } from "@app/components/ui/button";
import { Form } from "@app/components/ui/form";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { useIdpContext } from "@app/hooks/useIdpContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { build } from "@server/build";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { globalIdpQueries } from "@app/lib/queries";
import { useQueryClient } from "@tanstack/react-query";
import {
    GLOBAL_IDP_SYNC_DRAFT_KEYS,
    ORG_IDP_SYNC_DRAFT_KEYS,
    pickIdpDraft,
    supportsApiIntegration
} from "@app/lib/idpApiConfig";
import {
    compileRoleMappingExpression,
    defaultRoleMappingConfig,
    defaultSyncRoleMappingConfig,
    detectRoleMappingConfig,
    ensureMappingBuilderRuleIds,
    type RoleMappingConfig
} from "@app/lib/idpRoleMapping";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import type { ListRolesResponse } from "@server/routers/role";
import type { AxiosResponse } from "axios";
import { RefreshCwIcon, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useForm, useWatch, type UseFormReturn } from "react-hook-form";
import IdpGlobalPolicies from "./IdpGlobalPolicies";
import { useSaveIdp } from "./useSaveIdp";

type ProvisioningFormValues = {
    allowManualProvisioning: boolean;
    autoProvision: boolean;
    // read-only here (Connection tab): sync needs it
    apiIntegrationEnabled: boolean;
    directorySyncEnabled: boolean;
    directorySyncDeletions: boolean;
    mappingsLinked: boolean;
    orgMapping?: string;
    syncOrgMapping?: string;
    createMissingRoles: boolean;
    syncCreateMissingRoles: boolean;
};

function loadRoleMapping(
    expression: string | null | undefined,
    defaults: () => RoleMappingConfig
): RoleMappingConfig {
    const config = detectRoleMappingConfig(expression, defaults());
    return {
        ...config,
        mappingBuilder: {
            ...config.mappingBuilder,
            rules: ensureMappingBuilderRuleIds(config.mappingBuilder.rules)
        }
    };
}

/**
 * "Provisioning" tab: how users get into the org (manual, just in time,
 * directory sync) and, for org IdPs, with which roles.
 */
export default function IdpProvisioningTab() {
    const { orgId } = useIdpContext();
    return orgId ? <OrgProvisioning orgId={orgId} /> : <GlobalProvisioning />;
}

/** Directory sync needs the API integration, which is on the Connection tab. */
/**
 * Sync is saved as on, but the sync job skips it: the org's plan (org IdPs) or
 * the license (global IdPs; always unlocked on saas) doesn't include it.
 */
function useSyncPaused(): "plan" | "license" | undefined {
    const { idp, orgId } = useIdpContext();
    const { isPaidUser, hasEnterpriseLicense } = usePaidStatus();
    if (!(idp.idp.apiIntegrationEnabled && idp.idp.directorySyncEnabled)) {
        return undefined;
    }
    if (orgId) {
        return isPaidUser(tierMatrix.idpAPIIntegration) ? undefined : "plan";
    }
    return build === "saas" || hasEnterpriseLicense ? undefined : "license";
}

function SyncNeedsApiHint() {
    const t = useTranslations();
    const { settingsPath } = useIdpContext();
    return (
        <>
            {t.rich("idpProvisioningSyncNeedsApi", {
                link: (chunks) => (
                    <Link
                        href={`${settingsPath}/integration`}
                        className="text-primary hover:underline"
                    >
                        {chunks}
                    </Link>
                )
            })}
        </>
    );
}

/**
 * Google and Azure IdPs created before 1.28 recognize users by their email.
 * Sync can't be turned on until they're migrated to permanent IDs: before it,
 * sync could miss users stored under another of their addresses and create a
 * second account for them, which the migration then can't link (see
 * `syncBlockedByLegacyIdentifier`).
 */
function SyncLegacyIdentifierWarning() {
    const t = useTranslations();
    const { idp, variant } = useIdpContext();
    const [open, setOpen] = useState(false);

    const paywalled = useIdpApiIntegrationPaywalled();

    // like the banner: only once the API integration is on, which sync needs
    // anyway and the migration reads the directory with
    if (
        paywalled ||
        !idp.idp.apiIntegrationEnabled ||
        !usesLegacyIdentifier(variant, idp.idpOidcConfig?.identifierPath)
    ) {
        return null;
    }

    return (
        <>
            <Alert variant="warning">
                <TriangleAlert className="size-4" />
                <AlertTitle>
                    {t("idpDirectorySyncMigrateFirstTitle")}
                </AlertTitle>
                <AlertDescription className="space-y-3">
                    <p>{t("idpDirectorySyncMigrateFirstDescription")}</p>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setOpen(true)}
                    >
                        {t("idpIdentifierMigrationReview")}
                    </Button>
                </AlertDescription>
            </Alert>
            <IdpIdentifierMigrationCredenza open={open} setOpen={setOpen} />
        </>
    );
}

/** Outcome of the last sync run (scheduled or "Sync now"), from the org's policy. */
type LastSyncResult = {
    orgId: string;
    lastSyncAttemptedAt: number | null;
    lastSyncStatus: string | null;
    lastSyncError: string | null;
    lastSyncUsersSkipped: number | null;
    lastSyncUsersUnreadable: number | null;
    lastSyncUsersUnidentified: number | null;
};

/** Under the directory sync option while it's on: last synced (org IdPs) and the preview. */
function SyncExtra({
    available,
    lastSyncedAt,
    onPreview
}: {
    available: boolean;
    /** Org IdPs only. */
    lastSyncedAt?: number | null;
    onPreview: () => void;
}) {
    const t = useTranslations();
    if (!available) {
        return null;
    }
    return (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <PreviewButton onClick={onPreview} />
            {lastSyncedAt !== undefined && (
                <span className="text-sm text-muted-foreground">
                    {t("idpSyncLastSynced")}:{" "}
                    <Timestamp
                        value={lastSyncedAt}
                        fallback={t("idpSyncNever")}
                    />
                </span>
            )}
        </div>
    );
}

/**
 * Why the last sync didn't fully apply, so a sync failing in the background
 * (e.g. the API integration's credentials stopped working) doesn't go unseen.
 * Nothing when it succeeded. The legacy identifier and a missing role mapping
 * already have their own messages on this page.
 */
function LastSyncProblem({ lastSync }: { lastSync: LastSyncResult }) {
    const t = useTranslations();
    const { lastSyncAttemptedAt, lastSyncStatus, lastSyncError } = lastSync;
    const usersSkipped = lastSync.lastSyncUsersSkipped ?? 0;
    if (!lastSyncAttemptedAt) {
        return null;
    }

    const attemptedAt = <Timestamp value={lastSyncAttemptedAt} />;

    if (lastSyncStatus === "failed") {
        return (
            <Alert variant="destructive">
                <TriangleAlert className="size-4" />
                <AlertTitle>{t("idpSyncLastFailedTitle")}</AlertTitle>
                <AlertDescription className="space-y-2">
                    <p>
                        {t.rich("idpSyncLastFailedDescription", {
                            time: () => attemptedAt
                        })}
                    </p>
                    {lastSyncError && (
                        <p className="break-words font-mono text-xs">
                            {lastSyncError}
                        </p>
                    )}
                </AlertDescription>
            </Alert>
        );
    }

    if (lastSyncStatus === "notEntitled") {
        return (
            <Alert variant="warning">
                <TriangleAlert className="size-4" />
                <AlertTitle>{t("idpSyncLastSkippedTitle")}</AlertTitle>
                <AlertDescription>
                    {t("idpSyncLastNotEntitledDescription")}
                </AlertDescription>
            </Alert>
        );
    }

    if (lastSyncStatus !== "success") {
        return null;
    }

    // a run can hit the user limit and have users it couldn't sync, so both can show
    return (
        <>
            {usersSkipped > 0 && (
                <Alert variant="warning">
                    <TriangleAlert className="size-4" />
                    <AlertTitle>{t("idpSyncLastUserLimitTitle")}</AlertTitle>
                    <AlertDescription>
                        {t("idpSyncLastUserLimitDescription", {
                            count: usersSkipped
                        })}
                    </AlertDescription>
                </Alert>
            )}
            <IdpSyncRemovalsPausedAlert
                usersUnreadable={lastSync.lastSyncUsersUnreadable ?? 0}
                usersUnidentified={lastSync.lastSyncUsersUnidentified ?? 0}
                orgId={lastSync.orgId}
            />
        </>
    );
}

/**
 * The sync preview: runs on the form's values (`draft`), so a change can be
 * checked before saving. Applying runs the saved settings, so it's blocked
 * while the preview differs from them.
 */
function useSyncPreview({
    form,
    buildPayload,
    draftKeys
}: {
    form: UseFormReturn<ProvisioningFormValues>;
    buildPayload: (values: ProvisioningFormValues) => Record<string, unknown>;
    draftKeys: readonly string[];
}) {
    const { idp } = useIdpContext();
    const { isPaidUser } = usePaidStatus();
    const [draft, setDraft] = useState<Record<string, unknown>>();
    const [open, setOpen] = useState(false);

    const savedSyncEnabled =
        idp.idp.apiIntegrationEnabled && idp.idp.directorySyncEnabled;
    const formSyncEnabled = useWatch({
        control: form.control,
        name: "directorySyncEnabled"
    });

    // what's saved, to tell whether a preview shows unsaved changes
    const savedDraftJson = useMemo(
        () =>
            JSON.stringify(
                pickIdpDraft(
                    buildPayload(
                        form.formState.defaultValues as ProvisioningFormValues
                    ),
                    draftKeys
                )
            ),
        // the form's defaults are reset to the saved values on save
        [idp]
    );

    return {
        // the server refuses the sync too, so don't offer it without the plan
        available:
            idp.idp.apiIntegrationEnabled &&
            formSyncEnabled &&
            isPaidUser(tierMatrix.idpAPIIntegration),
        open,
        setOpen,
        draft,
        blockedReason: !savedSyncEnabled
            ? ("syncNotSaved" as const)
            : draft && JSON.stringify(draft) !== savedDraftJson
              ? ("unsavedChanges" as const)
              : null,
        openPreview: () => {
            setDraft(pickIdpDraft(buildPayload(form.getValues()), draftKeys));
            setOpen(true);
        }
    };
}

function PreviewButton({ onClick }: { onClick: () => void }) {
    const t = useTranslations();
    return (
        <Button
            type="button"
            variant="outline"
            onClick={onClick}
            className="gap-2"
        >
            <RefreshCwIcon className="size-4 flex-none" />
            {t("idpSyncNow")}
        </Button>
    );
}

function OrgProvisioning({ orgId }: { orgId: string }) {
    const syncPaused = useSyncPaused();
    const t = useTranslations();
    const router = useRouter();
    const { env } = useEnvContext();
    const api = createApiClient({ env });
    const { idp, variant, apiBase, settingsPath } = useIdpContext();
    const { save, saving } = useSaveIdp();
    const policy = idp.idpOrg;

    const [roles, setRoles] = useState<RoleMappingRoleOption[]>([]);
    const [roleMapping, setRoleMapping] = useState(() =>
        loadRoleMapping(policy?.roleMapping, defaultRoleMappingConfig)
    );
    const [syncRoleMapping, setSyncRoleMapping] = useState(() =>
        loadRoleMapping(policy?.syncRoleMapping, defaultSyncRoleMappingConfig)
    );

    const form = useForm<ProvisioningFormValues>({
        defaultValues: {
            allowManualProvisioning: idp.idp.allowManualProvisioning,
            autoProvision: policy?.autoProvision ?? idp.idp.autoProvision,
            apiIntegrationEnabled: idp.idp.apiIntegrationEnabled,
            directorySyncEnabled:
                idp.idp.apiIntegrationEnabled && idp.idp.directorySyncEnabled,
            directorySyncDeletions: policy?.directorySyncDeletions ?? true,
            mappingsLinked: policy?.mappingsLinked ?? true,
            orgMapping: policy?.orgMapping ?? "",
            syncOrgMapping: policy?.syncOrgMapping ?? "",
            createMissingRoles: policy?.createMissingRoles ?? false,
            syncCreateMissingRoles: policy?.syncCreateMissingRoles ?? false
        }
    });

    useEffect(() => {
        api.get<AxiosResponse<ListRolesResponse>>(`/org/${orgId}/roles`)
            .then((res) => setRoles(res.data.data.roles))
            .catch((e) =>
                toast({
                    variant: "destructive",
                    title: t("accessRoleErrorFetch"),
                    description: formatAxiosError(
                        e,
                        t("accessRoleErrorFetchDescription")
                    )
                })
            );
    }, [orgId]);

    function buildPayload(values: ProvisioningFormValues) {
        const roleMappingExpression = compileRoleMappingExpression(roleMapping);
        const orgMapping = values.orgMapping?.trim() || null;
        return {
            allowManualProvisioning: values.allowManualProvisioning,
            autoProvision: values.autoProvision,
            directorySyncEnabled:
                idp.idp.apiIntegrationEnabled && values.directorySyncEnabled,
            directorySyncDeletions: values.directorySyncDeletions,
            roleMapping: roleMappingExpression,
            // linked mappings: sync uses the JIT ones
            syncRoleMapping:
                (values.mappingsLinked
                    ? roleMappingExpression
                    : compileRoleMappingExpression(syncRoleMapping)) || null,
            orgMapping,
            // linked mappings: sync uses the JIT org mapping
            syncOrgMapping: values.mappingsLinked
                ? orgMapping
                : values.syncOrgMapping?.trim() || null,
            mappingsLinked: values.mappingsLinked,
            createMissingRoles: values.createMissingRoles,
            syncCreateMissingRoles: values.mappingsLinked
                ? values.createMissingRoles
                : values.syncCreateMissingRoles
        };
    }

    const preview = useSyncPreview({
        form,
        buildPayload,
        draftKeys: ORG_IDP_SYNC_DRAFT_KEYS
    });

    async function onSubmit(values: ProvisioningFormValues) {
        const payload = buildPayload(values);
        if (values.autoProvision && !payload.roleMapping) {
            toast({
                title: t("error"),
                description: t("idpRoleMappingRequiredForJit"),
                variant: "destructive"
            });
            return;
        }
        // the saved values become the form's defaults (the preview compares them)
        if (await save(payload)) {
            form.reset(values);
        }
    }

    return (
        <SettingsContainer>
            <SettingsSection>
                <SettingsSectionHeader>
                    <SettingsSectionTitle>
                        {t("idpUserProvisioning")}
                    </SettingsSectionTitle>
                    <SettingsSectionDescription>
                        {t("idpUserProvisioningDescription")}{" "}
                        <LearnMoreLink href="/manage/identity-providers/add-an-idp#how-users-get-into-an-organization" />
                    </SettingsSectionDescription>
                </SettingsSectionHeader>
                <SettingsSectionBody>
                    <Form {...form}>
                        <form
                            id="idp-provisioning-form"
                            className="space-y-6"
                            onSubmit={form.handleSubmit(onSubmit)}
                        >
                            <IdpUserProvisioningFields
                                testResultsApiBase={apiBase}
                                syncAvailable={supportsApiIntegration(variant)}
                                syncNeedsApiHint={<SyncNeedsApiHint />}
                                syncPaused={syncPaused}
                                syncWarning={
                                    <>
                                        <SyncLegacyIdentifierWarning />
                                        {preview.available && policy && (
                                            <LastSyncProblem
                                                lastSync={policy}
                                            />
                                        )}
                                    </>
                                }
                                syncBlocked={usesLegacyIdentifier(
                                    variant,
                                    idp.idpOidcConfig?.identifierPath
                                )}
                                syncExtra={
                                    <SyncExtra
                                        available={preview.available}
                                        lastSyncedAt={
                                            policy?.lastSyncedAt ?? null
                                        }
                                        onPreview={preview.openPreview}
                                    />
                                }
                                orgId={orgId}
                                roles={roles}
                                jitRoleMapping={roleMapping}
                                onJitRoleMappingChange={setRoleMapping}
                                syncRoleMapping={syncRoleMapping}
                                onSyncRoleMappingChange={setSyncRoleMapping}
                            />
                        </form>
                    </Form>
                </SettingsSectionBody>
                <SettingsSectionFooter>
                    <Button
                        type="submit"
                        form="idp-provisioning-form"
                        loading={saving}
                        disabled={saving}
                    >
                        {t("saveSettings")}
                    </Button>
                </SettingsSectionFooter>
            </SettingsSection>

            <IdpSyncNowDialog
                open={preview.open}
                setOpen={preview.setOpen}
                orgId={orgId}
                idpId={String(idp.idp.idpId)}
                lastSyncedAt={policy?.lastSyncedAt ?? null}
                onSynced={() => router.refresh()}
                draft={preview.draft}
                applyBlockedReason={preview.blockedReason}
                integrationHref={`${settingsPath}/integration`}
            />
        </SettingsContainer>
    );
}

function GlobalProvisioning() {
    const syncPaused = useSyncPaused();
    const t = useTranslations();
    const router = useRouter();
    const queryClient = useQueryClient();
    const { idp, idpId, variant, apiBase, settingsPath } = useIdpContext();
    const { save, saving } = useSaveIdp();

    // the default mappings, used for orgs without a policy (see IdpGlobalPolicies)
    const [roleMapping, setRoleMapping] = useState(() =>
        loadRoleMapping(idp.idp.defaultRoleMapping, defaultRoleMappingConfig)
    );
    const [syncRoleMapping, setSyncRoleMapping] = useState(() =>
        loadRoleMapping(
            idp.idp.defaultSyncRoleMapping,
            defaultSyncRoleMappingConfig
        )
    );

    const form = useForm<ProvisioningFormValues>({
        defaultValues: {
            allowManualProvisioning: idp.idp.allowManualProvisioning,
            autoProvision: idp.idp.autoProvision,
            apiIntegrationEnabled: idp.idp.apiIntegrationEnabled,
            directorySyncEnabled:
                idp.idp.apiIntegrationEnabled && idp.idp.directorySyncEnabled,
            directorySyncDeletions: idp.idp.directorySyncDeletions,
            mappingsLinked: idp.idp.defaultMappingsLinked,
            orgMapping: idp.idp.defaultOrgMapping ?? "",
            syncOrgMapping: idp.idp.defaultSyncOrgMapping ?? "",
            createMissingRoles: idp.idp.defaultCreateMissingRoles,
            syncCreateMissingRoles: idp.idp.defaultSyncCreateMissingRoles
        }
    });
    const [
        autoProvision,
        directorySyncEnabled,
        linked,
        createMissingRoles,
        syncCreateMissingRoles
    ] = useWatch({
        control: form.control,
        name: [
            "autoProvision",
            "directorySyncEnabled",
            "mappingsLinked",
            "createMissingRoles",
            "syncCreateMissingRoles"
        ]
    });
    const syncOn = idp.idp.apiIntegrationEnabled && directorySyncEnabled;

    function buildPayload(values: ProvisioningFormValues) {
        const roleMappingExpression = compileRoleMappingExpression(roleMapping);
        const orgMapping = values.orgMapping?.trim() ?? "";
        // while linked, sync gets the JIT mappings
        return {
            allowManualProvisioning: values.allowManualProvisioning,
            autoProvision: values.autoProvision,
            directorySyncEnabled:
                idp.idp.apiIntegrationEnabled && values.directorySyncEnabled,
            directorySyncDeletions: values.directorySyncDeletions,
            defaultRoleMapping: roleMappingExpression,
            defaultOrgMapping: orgMapping,
            defaultCreateMissingRoles: values.createMissingRoles,
            defaultSyncRoleMapping: values.mappingsLinked
                ? roleMappingExpression
                : compileRoleMappingExpression(syncRoleMapping),
            defaultSyncOrgMapping: values.mappingsLinked
                ? orgMapping
                : (values.syncOrgMapping?.trim() ?? ""),
            defaultSyncCreateMissingRoles: values.mappingsLinked
                ? values.createMissingRoles
                : values.syncCreateMissingRoles,
            defaultMappingsLinked: values.mappingsLinked
        };
    }

    const preview = useSyncPreview({
        form,
        buildPayload,
        draftKeys: GLOBAL_IDP_SYNC_DRAFT_KEYS
    });

    async function onSubmit(values: ProvisioningFormValues) {
        if (await save(buildPayload(values))) {
            form.reset(values);
            // the policies section reads the IdP through its own query
            await queryClient.invalidateQueries({
                queryKey: globalIdpQueries.idp({ idpId: String(idpId) })
                    .queryKey
            });
        }
    }

    return (
        <SettingsContainer>
            <SettingsSection>
                <SettingsSectionHeader>
                    <SettingsSectionTitle>
                        {t("idpUserProvisioning")}
                    </SettingsSectionTitle>
                    <SettingsSectionDescription>
                        {t("idpUserProvisioningDescription")}{" "}
                        <LearnMoreLink href="/manage/identity-providers/add-an-idp#how-users-get-into-an-organization" />
                    </SettingsSectionDescription>
                </SettingsSectionHeader>
                <SettingsSectionBody>
                    <Form {...form}>
                        <form
                            id="idp-provisioning-form"
                            className="space-y-6"
                            onSubmit={form.handleSubmit(onSubmit)}
                        >
                            <IdpProvisioningMethodFields
                                syncAvailable={supportsApiIntegration(variant)}
                                jitPaywalled={false}
                                syncNeedsApiHint={<SyncNeedsApiHint />}
                                syncPaused={syncPaused}
                                syncWarning={<SyncLegacyIdentifierWarning />}
                                syncBlocked={usesLegacyIdentifier(
                                    variant,
                                    idp.idpOidcConfig?.identifierPath
                                )}
                                syncExtra={
                                    <SyncExtra
                                        available={preview.available}
                                        onPreview={preview.openPreview}
                                    />
                                }
                            />

                            {(autoProvision || syncOn) && (
                                <SettingsFormGrid>
                                    <SettingsFormCell
                                        span="half"
                                        className="space-y-4"
                                    >
                                        <SettingsSubsectionHeader>
                                            <SettingsSubsectionTitle>
                                                {t("defaultMappingsOptional")}
                                            </SettingsSubsectionTitle>
                                            <SettingsSubsectionDescription>
                                                {t(
                                                    "defaultMappingsOptionalDescription"
                                                )}
                                            </SettingsSubsectionDescription>
                                        </SettingsSubsectionHeader>
                                        <IdpLinkedMappingsFields
                                            testResultsApiBase={apiBase}
                                            syncAvailable={syncOn}
                                            jitAvailable={autoProvision}
                                            groupClaimsAvailable={
                                                idp.idp.apiIntegrationEnabled
                                            }
                                            linked={linked}
                                            onLinkedChange={(nextLinked) => {
                                                if (!nextLinked) {
                                                    // start the sync mappings from the shared ones
                                                    setSyncRoleMapping(
                                                        roleMapping
                                                    );
                                                    form.setValue(
                                                        "syncCreateMissingRoles",
                                                        form.getValues(
                                                            "createMissingRoles"
                                                        )
                                                    );
                                                    form.setValue(
                                                        "syncOrgMapping",
                                                        form.getValues(
                                                            "orgMapping"
                                                        ) ?? ""
                                                    );
                                                }
                                                form.setValue(
                                                    "mappingsLinked",
                                                    nextLinked
                                                );
                                            }}
                                            jit={{
                                                roleMapping,
                                                onRoleMappingChange:
                                                    setRoleMapping,
                                                orgMappingField: {
                                                    control: form.control,
                                                    name: "orgMapping",
                                                    labelKey:
                                                        "defaultMappingsOrg"
                                                },
                                                createMissingRoles,
                                                onCreateMissingRolesChange: (
                                                    checked
                                                ) =>
                                                    form.setValue(
                                                        "createMissingRoles",
                                                        checked
                                                    )
                                            }}
                                            sync={{
                                                roleMapping: syncRoleMapping,
                                                onRoleMappingChange:
                                                    setSyncRoleMapping,
                                                orgMappingField: {
                                                    control: form.control,
                                                    name: "syncOrgMapping",
                                                    labelKey:
                                                        "defaultMappingsOrg"
                                                },
                                                createMissingRoles:
                                                    syncCreateMissingRoles,
                                                onCreateMissingRolesChange: (
                                                    checked
                                                ) =>
                                                    form.setValue(
                                                        "syncCreateMissingRoles",
                                                        checked
                                                    )
                                            }}
                                            roles={[]}
                                            fieldIdPrefix="admin-idp-default-role"
                                            showFreeformRoleNamesHint
                                        />
                                    </SettingsFormCell>
                                </SettingsFormGrid>
                            )}
                        </form>
                    </Form>
                </SettingsSectionBody>
                <SettingsSectionFooter>
                    <Button
                        type="submit"
                        form="idp-provisioning-form"
                        loading={saving}
                        disabled={saving}
                    >
                        {t("saveSettings")}
                    </Button>
                </SettingsSectionFooter>
            </SettingsSection>

            {/* policies only apply to JIT and sync; manual provisioning picks the org itself */}
            {(autoProvision || syncOn) && <IdpGlobalPolicies />}

            <IdpSyncNowDialog
                open={preview.open}
                setOpen={preview.setOpen}
                idpId={String(idp.idp.idpId)}
                onSynced={() => router.refresh()}
                draft={preview.draft}
                applyBlockedReason={preview.blockedReason}
                integrationHref={`${settingsPath}/integration`}
            />
        </SettingsContainer>
    );
}
