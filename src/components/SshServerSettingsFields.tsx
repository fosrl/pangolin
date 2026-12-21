"use client";

import {
    InfoSection,
    InfoSectionContent,
    InfoSections,
    InfoSectionTitle
} from "@app/components/InfoSection";
import { SettingsFormCell } from "@app/components/Settings";
import LearnMoreLink from "@app/components/LearnMoreLink";
import {
    StrategySelect,
    type StrategyOption
} from "@app/components/StrategySelect";
import { Input } from "@app/components/ui/input";
import { Label } from "@app/components/ui/label";
import { useTranslations } from "next-intl";
import { useMemo } from "react";

export type SshServerSettingsFormFields = {
    pamMode: "passthrough" | "push";
    standardDaemonLocation: "site" | "remote";
    authDaemonPort: string;
};

type SshServerSettingsFieldsProps = {
    pamMode: "passthrough" | "push";
    standardDaemonLocation: "site" | "remote";
    authDaemonPort: string;
    onPamModeChange: (value: "passthrough" | "push") => void;
    onStandardDaemonLocationChange: (value: "site" | "remote") => void;
    onAuthDaemonPortChange: (value: string) => void;
    authDaemonPortError?: string;
    sshServerMode: "standard" | "native";
    serverModeDisplay: "badge" | "select";
    onServerModeChange?: (mode: "standard" | "native") => void;
    sshServerModeOptions?: StrategyOption<"standard" | "native">[];
    idPrefix?: string;
};

const SSH_DOCS = "/manage/ssh";

export type SshDocsAnchor =
    "mode" | "authentication-method" | "auth-daemon-location" | "daemon-port";

/** Learn-more link to a section of the SSH docs, placed next to a label. */
export function SshDocsLink({ anchor }: { anchor: SshDocsAnchor }) {
    return (
        <span className="text-sm font-normal">
            <LearnMoreLink href={`${SSH_DOCS}#${anchor}`} />
        </span>
    );
}

/** Section label for an SSH setting, with a learn-more link next to it. */
export function SshSettingLabel({
    label,
    anchor
}: {
    label: string;
    anchor: SshDocsAnchor;
}) {
    return (
        <div className="flex items-center gap-2">
            <p className="font-semibold text-sm">{label}</p>
            <SshDocsLink anchor={anchor} />
        </div>
    );
}

export function SshServerSettingsFields({
    pamMode,
    standardDaemonLocation,
    authDaemonPort,
    onPamModeChange,
    onStandardDaemonLocationChange,
    onAuthDaemonPortChange,
    authDaemonPortError,
    sshServerMode,
    serverModeDisplay,
    onServerModeChange,
    sshServerModeOptions,
    idPrefix = "ssh-server"
}: SshServerSettingsFieldsProps) {
    const t = useTranslations();
    const isNative = sshServerMode === "native";
    const showDaemonLocation = !isNative && pamMode === "push";
    const showDaemonPort =
        !isNative && pamMode === "push" && standardDaemonLocation === "remote";

    const authMethodOptions = useMemo(
        (): StrategyOption<"passthrough" | "push">[] => [
            {
                id: "passthrough",
                title: t("sshAuthMethodManual"),
                description: t("sshAuthMethodManualDescription")
            },
            {
                id: "push",
                title: t("sshAuthMethodAutomated"),
                description: t("sshAuthMethodAutomatedDescription")
            }
        ],
        [t]
    );

    const daemonLocationOptions = useMemo(
        (): StrategyOption<"site" | "remote">[] => [
            {
                id: "site",
                title: t("internalResourceAuthDaemonSite"),
                description: t("sshDaemonLocationSiteDescription")
            },
            {
                id: "remote",
                title: t("sshDaemonLocationRemote"),
                description: t("sshDaemonLocationRemoteDescription")
            }
        ],
        [t]
    );

    const defaultSshServerModeOptions = useMemo(
        (): StrategyOption<"standard" | "native">[] => [
            {
                id: "native",
                title: t("sshServerModePangolin"),
                description: t("sshServerModeNativeDescription")
            },
            {
                id: "standard",
                title: t("sshServerModeStandard"),
                description: t("sshServerModeStandardDescription")
            }
        ],
        [t]
    );

    const modeOptions = sshServerModeOptions ?? defaultSshServerModeOptions;

    return (
        <>
            <SettingsFormCell span="full">
                {serverModeDisplay === "badge" ? (
                    <InfoSections size="sm">
                        <InfoSection>
                            <InfoSectionTitle>
                                {t("sshServerMode")}
                            </InfoSectionTitle>
                            <InfoSectionContent>
                                {sshServerMode === "standard"
                                    ? t("sshServerModeStandard")
                                    : t("sshServerModePangolin")}
                            </InfoSectionContent>
                        </InfoSection>
                    </InfoSections>
                ) : (
                    <div className="space-y-2">
                        <SshSettingLabel
                            label={t("sshServerMode")}
                            anchor="mode"
                        />
                        <StrategySelect<"standard" | "native">
                            idPrefix={`${idPrefix}-mode`}
                            value={sshServerMode}
                            options={modeOptions}
                            onChange={(value) => onServerModeChange?.(value)}
                            cols={2}
                        />
                    </div>
                )}
            </SettingsFormCell>

            <SettingsFormCell span="full">
                <div className="space-y-2">
                    <SshSettingLabel
                        label={t("sshAuthenticationMethod")}
                        anchor="authentication-method"
                    />
                    <StrategySelect<"passthrough" | "push">
                        idPrefix={`${idPrefix}-auth`}
                        value={pamMode}
                        options={authMethodOptions}
                        onChange={onPamModeChange}
                        cols={2}
                    />
                </div>
            </SettingsFormCell>

            {showDaemonLocation && (
                <SettingsFormCell span="full">
                    <div className="space-y-2">
                        <SshSettingLabel
                            label={t("sshAuthDaemonLocation")}
                            anchor="auth-daemon-location"
                        />
                        <StrategySelect<"site" | "remote">
                            idPrefix={`${idPrefix}-daemon`}
                            value={standardDaemonLocation}
                            options={daemonLocationOptions}
                            onChange={onStandardDaemonLocationChange}
                            cols={2}
                        />
                        <p className="text-sm text-muted-foreground">
                            {t("sshDaemonDisclaimer")}
                        </p>
                    </div>
                </SettingsFormCell>
            )}

            {showDaemonPort && (
                <SettingsFormCell span="half">
                    <div className="grid gap-2">
                        <div className="flex items-center gap-2">
                            <Label htmlFor={`${idPrefix}-daemon-port`}>
                                {t("sshDaemonPort")}
                            </Label>
                            <SshDocsLink anchor="daemon-port" />
                        </div>
                        <Input
                            id={`${idPrefix}-daemon-port`}
                            type="number"
                            min={1}
                            max={65535}
                            value={authDaemonPort}
                            onChange={(e) =>
                                onAuthDaemonPortChange(e.target.value)
                            }
                        />
                        {authDaemonPortError ? (
                            <p className="text-destructive text-sm">
                                {authDaemonPortError}
                            </p>
                        ) : null}
                    </div>
                </SettingsFormCell>
            )}
        </>
    );
}
