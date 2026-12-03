"use client";

import { HorizontalTabs } from "@app/components/HorizontalTabs";
import IdpMappingTabs from "@app/components/IdpMappingTabs";
import IdpProvisioningMethodFields, {
    type IdpProvisioningMethodFormValues
} from "@app/components/IdpProvisioningMethodFields";
import { RoleMappingRoleOption } from "@app/components/RoleMappingConfigFields";
import {
    SettingsFormCell,
    SettingsFormGrid,
    SettingsSubsectionDescription,
    SettingsSubsectionHeader,
    SettingsSubsectionTitle
} from "@app/components/Settings";
import { SwitchInput } from "@app/components/SwitchInput";
import { RoleMappingConfig } from "@app/lib/idpRoleMapping";
import { useTranslations } from "next-intl";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { Alert, AlertDescription } from "@app/components/ui/alert";
import { AlertTriangle } from "lucide-react";

export type IdpUserProvisioningFormValues = IdpProvisioningMethodFormValues & {
    mappingsLinked: boolean;
    orgMapping?: string;
    syncOrgMapping?: string;
    createMissingRoles: boolean;
    syncCreateMissingRoles: boolean;
};

type IdpUserProvisioningFieldsProps = {
    /**
     * `/idp/:idpId` or `/org/:orgId/idp/:idpId`: the mapping playground prefills
     * the claims of this IdP's latest completed test link.
     */
    testResultsApiBase?: string;
    /** Directory sync is only offered for providers with an API integration (google/azure). */
    syncAvailable: boolean;
    /** See `IdpProvisioningMethodFields`. */
    syncNeedsApiHint?: ReactNode;
    /** See `IdpProvisioningMethodFields`. */
    syncExtra?: ReactNode;
    /** See `IdpProvisioningMethodFields`. */
    syncPaused?: "plan" | "license";
    /** See `IdpProvisioningMethodFields`. */
    syncWarning?: ReactNode;
    /** See `IdpProvisioningMethodFields`. */
    syncBlocked?: boolean;
    orgId: string;
    roles: RoleMappingRoleOption[];
    jitRoleMapping: RoleMappingConfig;
    onJitRoleMappingChange: Dispatch<SetStateAction<RoleMappingConfig>>;
    syncRoleMapping: RoleMappingConfig;
    onSyncRoleMappingChange: Dispatch<SetStateAction<RoleMappingConfig>>;
};

/**
 * Manual, JIT and sync toggles, then the mappings. While `mappingsLinked` is on,
 * one editor (the JIT state) is used for both methods.
 */
// Must be rendered inside the `<Form>` of a form with `IdpUserProvisioningFormValues` fields.
export default function IdpUserProvisioningFields({
    syncAvailable,
    syncNeedsApiHint,
    syncExtra,
    syncPaused,
    syncWarning,
    syncBlocked,
    orgId,
    roles,
    jitRoleMapping,
    onJitRoleMappingChange,
    syncRoleMapping,
    onSyncRoleMappingChange,
    testResultsApiBase
}: IdpUserProvisioningFieldsProps) {
    const t = useTranslations();
    const form = useFormContext<IdpUserProvisioningFormValues>();

    const [autoProvision, watchedSyncEnabled, watchedMappingsLinked] = useWatch(
        {
            control: form.control,
            name: ["autoProvision", "directorySyncEnabled", "mappingsLinked"]
        }
    );
    const directorySyncEnabled = syncAvailable && watchedSyncEnabled;
    // the switch and the separate editors only show once sync is on; while it's off
    // the stored value is kept, so separate sync mappings aren't lost
    const mappingsLinked = !directorySyncEnabled || watchedMappingsLinked;
    const createMissingRoles = form.watch("createMissingRoles") ?? false;
    const syncCreateMissingRoles =
        form.watch("syncCreateMissingRoles") ?? false;

    // the API integration adds `groups` / `groupNames` to the claims (google/azure)
    const apiIntegrationEnabled = useWatch({
        control: form.control,
        name: "apiIntegrationEnabled"
    });
    const groupClaimsAvailable = syncAvailable && apiIntegrationEnabled;

    const showJitMappings = autoProvision;
    const showSyncMappings = directorySyncEnabled;
    // choosing separate mappings only matters when both methods are on
    const showSeparateToggle = showJitMappings && showSyncMappings;

    const syncEditor = (
        <IdpMappingTabs
            testResultsApiBase={testResultsApiBase}
            groupClaimsAvailable={groupClaimsAvailable}
            fieldIdPrefix="org-idp-sync-mappings"
            orgId={orgId}
            roles={roles}
            roleMapping={syncRoleMapping}
            onRoleMappingChange={onSyncRoleMappingChange}
            orgMappingField={{
                control: form.control,
                name: "syncOrgMapping"
            }}
            createMissingRoles={syncCreateMissingRoles}
            onCreateMissingRolesChange={(checked) =>
                form.setValue("syncCreateMissingRoles", checked)
            }
        />
    );

    return (
        <div className="space-y-6">
            <IdpProvisioningMethodFields
                syncAvailable={syncAvailable}
                syncNeedsApiHint={syncNeedsApiHint}
                syncExtra={syncExtra}
                syncPaused={syncPaused}
                syncWarning={syncWarning}
                syncBlocked={syncBlocked}
            />

            {(showJitMappings || showSyncMappings) && (
                <SettingsFormGrid>
                    <SettingsFormCell span="half" className="space-y-4">
                        <SettingsSubsectionHeader>
                            <SettingsSubsectionTitle>
                                {t("idpMappings")}
                            </SettingsSubsectionTitle>
                            <SettingsSubsectionDescription>
                                {t("idpMappingsDescription")}
                            </SettingsSubsectionDescription>
                        </SettingsSubsectionHeader>

                        {showSeparateToggle && (
                            <SwitchInput
                                id="mappings-separate-toggle"
                                label={t("idpMappingsSeparate")}
                                description={t(
                                    "idpMappingsSeparateDescription"
                                )}
                                checked={!mappingsLinked}
                                onCheckedChange={(separate) => {
                                    if (separate) {
                                        // start the sync mappings from the shared ones
                                        onSyncRoleMappingChange(jitRoleMapping);
                                        form.setValue(
                                            "syncOrgMapping",
                                            form.getValues("orgMapping") ?? ""
                                        );
                                        form.setValue(
                                            "syncCreateMissingRoles",
                                            form.getValues("createMissingRoles")
                                        );
                                    }
                                    form.setValue("mappingsLinked", !separate);
                                }}
                            />
                        )}

                        {mappingsLinked ? (
                            <IdpMappingTabs
                                testResultsApiBase={testResultsApiBase}
                                groupClaimsAvailable={groupClaimsAvailable}
                                fieldIdPrefix="org-idp-mappings"
                                orgId={orgId}
                                roles={roles}
                                roleMapping={jitRoleMapping}
                                onRoleMappingChange={onJitRoleMappingChange}
                                orgMappingField={{
                                    control: form.control,
                                    name: "orgMapping"
                                }}
                                createMissingRoles={createMissingRoles}
                                onCreateMissingRolesChange={(checked) =>
                                    form.setValue("createMissingRoles", checked)
                                }
                            />
                        ) : !showSeparateToggle ? (
                            // only sync is on: its own mappings, no tabs needed
                            syncEditor
                        ) : (
                            <>
                                <Alert variant="warning">
                                    <AlertTriangle className="h-4 w-4" />
                                    <AlertDescription>
                                        {t("idpMappingsSeparateWarning")}
                                    </AlertDescription>
                                </Alert>
                                {/* the methods that are on get a tab each */}
                                <HorizontalTabs
                                    clientSide
                                    defaultTab={0}
                                    items={[
                                        ...(showJitMappings
                                            ? [
                                                  {
                                                      title: t(
                                                          "idpMappingsJit"
                                                      ),
                                                      href: "#"
                                                  }
                                              ]
                                            : []),
                                        ...(showSyncMappings
                                            ? [
                                                  {
                                                      title: t(
                                                          "idpMappingsSync"
                                                      ),
                                                      href: "#"
                                                  }
                                              ]
                                            : [])
                                    ]}
                                >
                                    {[
                                        ...(showJitMappings
                                            ? [
                                                  <div key="jit">
                                                      <IdpMappingTabs
                                                          testResultsApiBase={
                                                              testResultsApiBase
                                                          }
                                                          groupClaimsAvailable={
                                                              groupClaimsAvailable
                                                          }
                                                          fieldIdPrefix="org-idp-jit-mappings"
                                                          orgId={orgId}
                                                          roles={roles}
                                                          roleMapping={
                                                              jitRoleMapping
                                                          }
                                                          onRoleMappingChange={
                                                              onJitRoleMappingChange
                                                          }
                                                          orgMappingField={{
                                                              control:
                                                                  form.control,
                                                              name: "orgMapping"
                                                          }}
                                                          createMissingRoles={
                                                              createMissingRoles
                                                          }
                                                          onCreateMissingRolesChange={(
                                                              checked
                                                          ) =>
                                                              form.setValue(
                                                                  "createMissingRoles",
                                                                  checked
                                                              )
                                                          }
                                                      />
                                                  </div>
                                              ]
                                            : []),
                                        ...(showSyncMappings
                                            ? [
                                                  <div key="sync">
                                                      {syncEditor}
                                                  </div>
                                              ]
                                            : [])
                                    ]}
                                </HorizontalTabs>
                            </>
                        )}
                    </SettingsFormCell>
                </SettingsFormGrid>
            )}
        </div>
    );
}
