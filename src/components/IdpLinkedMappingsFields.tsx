"use client";

import { HorizontalTabs } from "@app/components/HorizontalTabs";
import IdpMappingTabs from "@app/components/IdpMappingTabs";
import { RoleMappingRoleOption } from "@app/components/RoleMappingConfigFields";
import { SwitchInput } from "@app/components/SwitchInput";
import { RoleMappingConfig } from "@app/lib/idpRoleMapping";
import { useTranslations } from "next-intl";
import type { Dispatch, SetStateAction } from "react";
import { Alert, AlertDescription } from "@app/components/ui/alert";
import { AlertTriangle } from "lucide-react";

export type IdpMappingSet = {
    roleMapping: RoleMappingConfig;
    onRoleMappingChange: Dispatch<SetStateAction<RoleMappingConfig>>;
    orgMappingField: { control: unknown; name: string; labelKey?: string };
    createMissingRoles: boolean;
    onCreateMissingRolesChange: (checked: boolean) => void;
};

type IdpLinkedMappingsFieldsProps = {
    /**
     * `/idp/:idpId` or `/org/:orgId/idp/:idpId`: the mapping playground prefills
     * the claims of this IdP's latest completed test link.
     */
    testResultsApiBase?: string;
    /** Directory sync is on (google/azure only). When false, only the JIT editor is shown, without the switch. */
    syncAvailable: boolean;
    /**
     * Just-in-time provisioning is on. When false (only sync is on), the switch is
     * hidden and only the mappings sync uses are shown. Defaults to true.
     */
    jitAvailable?: boolean;
    linked: boolean;
    /** Called with the new value; the caller copies the JIT mappings to sync when unlinking. */
    onLinkedChange: (linked: boolean) => void;
    jit: IdpMappingSet;
    sync: IdpMappingSet;
    roles: RoleMappingRoleOption[];
    orgId?: string;
    fieldIdPrefix: string;
    showFreeformRoleNamesHint?: boolean;
    /** The IdP's API integration is on: offer `groupNames` / `groups` as builder claim paths. */
    groupClaimsAvailable?: boolean;
};

/**
 * Global IdP mappings (defaults or one org policy). While linked, one editor
 * (the JIT state) is saved to both JIT and sync.
 */
export default function IdpLinkedMappingsFields({
    syncAvailable,
    jitAvailable = true,
    linked,
    onLinkedChange,
    jit,
    sync,
    roles,
    orgId,
    fieldIdPrefix,
    showFreeformRoleNamesHint,
    groupClaimsAvailable,
    testResultsApiBase
}: IdpLinkedMappingsFieldsProps) {
    const t = useTranslations();

    const renderTabs = (set: IdpMappingSet, prefix: string) => (
        <IdpMappingTabs
            testResultsApiBase={testResultsApiBase}
            fieldIdPrefix={prefix}
            orgId={orgId}
            roles={roles}
            showFreeformRoleNamesHint={showFreeformRoleNamesHint}
            roleMapping={set.roleMapping}
            onRoleMappingChange={set.onRoleMappingChange}
            orgMappingField={set.orgMappingField}
            createMissingRoles={set.createMissingRoles}
            onCreateMissingRolesChange={set.onCreateMissingRolesChange}
            groupClaimsAvailable={groupClaimsAvailable}
        />
    );

    if (!syncAvailable) {
        return renderTabs(jit, fieldIdPrefix);
    }

    // only sync is on: choosing separate mappings doesn't matter, show what sync uses
    if (!jitAvailable) {
        return linked
            ? renderTabs(jit, fieldIdPrefix)
            : renderTabs(sync, `${fieldIdPrefix}-sync`);
    }

    return (
        <div className="space-y-4">
            <SwitchInput
                id={`${fieldIdPrefix}-mappings-separate-toggle`}
                label={t("idpMappingsSeparate")}
                description={t("idpMappingsSeparateDescription")}
                checked={!linked}
                onCheckedChange={(separate) => onLinkedChange(!separate)}
            />

            {linked ? (
                renderTabs(jit, fieldIdPrefix)
            ) : (
                <>
                    <Alert variant="warning">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertDescription>
                            {t("idpMappingsSeparateWarning")}
                        </AlertDescription>
                    </Alert>
                    <HorizontalTabs
                        clientSide
                        defaultTab={0}
                        items={[
                            { title: t("idpMappingsJit"), href: "#" },
                            { title: t("idpMappingsSync"), href: "#" }
                        ]}
                    >
                        <div>{renderTabs(jit, `${fieldIdPrefix}-jit`)}</div>
                        <div>{renderTabs(sync, `${fieldIdPrefix}-sync`)}</div>
                    </HorizontalTabs>
                </>
            )}
        </div>
    );
}
