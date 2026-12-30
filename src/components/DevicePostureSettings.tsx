"use client";

import ActionBanner from "@app/components/ActionBanner";
import { BlockedDevicesTable } from "@app/components/BlockedDevicesTable";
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
import {
    InfoSection,
    InfoSectionContent,
    InfoSections,
    InfoSectionTitle
} from "@app/components/InfoSection";
import { OsVersionSelect } from "@app/components/OsVersionSelect";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import {
    SettingsContainer,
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
import { SwitchInput } from "@app/components/SwitchInput";
import { Button } from "@app/components/ui/button";
import { CheckboxWithLabel } from "@app/components/ui/checkbox";
import {
    Form,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage
} from "@app/components/ui/form";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { zodResolver } from "@hookform/resolvers/zod";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import {
    PLATFORM_POSTURE_KEYS,
    POSTURE_KEYS,
    POSTURE_PLATFORMS,
    supportsMinOsVersion,
    type DevicePosturePolicy,
    type DevicePostureProfile,
    type PosturePlatform,
    type TestDevicePostureResponse
} from "@server/lib/devicePostureChecks";
import { cn } from "@app/lib/cn";
import { formatMinOsVersion, parseTypedOsVersion } from "@app/lib/osVersions";
import { AxiosResponse } from "axios";
import { ArrowRight, Plus, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useForm } from "react-hook-form";
import { FaApple, FaLinux, FaWindows } from "react-icons/fa";
import { SiAndroid } from "react-icons/si";
import { z } from "zod";

// product names, not translated
const PLATFORMS: Record<
    PosturePlatform,
    { name: string; Icon: typeof FaApple; versionExample: string }
> = {
    macos: { name: "macOS", Icon: FaApple, versionExample: "15.1" },
    windows: {
        name: "Windows",
        Icon: FaWindows,
        versionExample: "10.0.22631"
    },
    linux: { name: "Linux", Icon: FaLinux, versionExample: "" },
    ios: { name: "iOS", Icon: FaApple, versionExample: "18.0" },
    android: { name: "Android", Icon: SiAndroid, versionExample: "14" }
};

export function DevicePostureSettings({
    orgId,
    initialPolicy,
    failingDevices
}: {
    orgId: string;
    initialPolicy: DevicePosturePolicy | null;
    /** devices that fail the saved policy */
    failingDevices: number;
}) {
    const t = useTranslations();
    const router = useRouter();
    const api = createApiClient(useEnvContext());
    const { isPaidUser } = usePaidStatus();
    const paid = isPaidUser(tierMatrix.devicePosture);

    const [enabled, setEnabled] = useState(initialPolicy?.enabled ?? false);
    const profilesDisabled = !paid || !enabled;
    const [profiles, setProfiles] = useState<DevicePostureProfile[]>(
        initialPolicy?.profiles ?? []
    );
    const [editing, setEditing] = useState<DevicePostureProfile | null>(null);
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [preview, setPreview] = useState<TestDevicePostureResponse | null>(
        null
    );
    const [saving, startSaving] = useTransition();

    const available = POSTURE_PLATFORMS.filter(
        (p) => !profiles.some((profile) => profile.platform === p)
    );

    function applyProfile(updated: DevicePostureProfile) {
        const rest = profiles.filter((p) => p.platform !== updated.platform);
        setProfiles(
            POSTURE_PLATFORMS.flatMap((platform) =>
                [...rest, updated].filter((p) => p.platform === platform)
            )
        );
        setEditing(null);
    }

    async function save() {
        try {
            await api.post(`/org/${orgId}/device-posture`, {
                enabled,
                profiles
            });
            setConfirmOpen(false);
            toast({
                title: t("devicePostureUpdated"),
                description: t("devicePostureUpdatedDescription")
            });
            router.refresh();
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("devicePostureUpdateError"),
                description: formatAxiosError(
                    e,
                    t("devicePostureUpdateErrorDescription")
                )
            });
        }
    }

    function onSave() {
        startSaving(async () => {
            if (!enabled) {
                await save();
                return;
            }
            // show who would be cut off before it happens
            const result = await api
                .post<AxiosResponse<TestDevicePostureResponse>>(
                    `/org/${orgId}/device-posture/test?limit=1000`,
                    { profiles }
                )
                .then((res) => res.data.data)
                .catch(() => null);
            setPreview(result);
            setConfirmOpen(true);
        });
    }

    return (
        <SettingsContainer>
            {failingDevices > 0 && (
                <ActionBanner
                    variant="warning"
                    title={t("devicePostureFailingTitle", {
                        count: failingDevices
                    })}
                    titleIcon={<TriangleAlert className="h-5 w-5" />}
                    description={t("devicePostureFailingDescription")}
                    actions={
                        <Button variant="outline" asChild>
                            <Link
                                href={`/${orgId}/settings/clients/user?posture=failing`}
                            >
                                {t("devicePostureViewFailing")}
                                <ArrowRight className="ml-2 h-4 w-4" />
                            </Link>
                        </Button>
                    }
                />
            )}
            <SettingsSection>
                <SettingsSectionHeader>
                    <SettingsSectionTitle>
                        {t("devicePosture")}
                    </SettingsSectionTitle>
                    <SettingsSectionDescription>
                        {t("devicePostureDescription")}
                    </SettingsSectionDescription>
                </SettingsSectionHeader>
                <SettingsSectionBody>
                    <PaidFeaturesAlert tiers={tierMatrix.devicePosture} />

                    <SwitchInput
                        id="device-posture-enabled"
                        label={t("devicePostureRequire")}
                        description={t("devicePostureRequireDescription")}
                        checked={enabled}
                        // an org that lost the feature can still turn it off
                        disabled={!paid && !enabled}
                        onCheckedChange={setEnabled}
                    />

                    <div className={cn(profilesDisabled && "opacity-60")}>
                        <SettingsSubsectionHeader>
                            <SettingsSubsectionTitle>
                                {t("devicePostureAllowedOs")}
                            </SettingsSubsectionTitle>
                            <SettingsSubsectionDescription>
                                {t("devicePostureAllowedOsDescription")}
                            </SettingsSubsectionDescription>
                        </SettingsSubsectionHeader>
                        <div className="flex flex-wrap gap-2">
                            {available.map((platform) => {
                                const { name, Icon } = PLATFORMS[platform];
                                return (
                                    <Button
                                        key={platform}
                                        type="button"
                                        variant="outline"
                                        disabled={profilesDisabled}
                                        onClick={() =>
                                            setEditing({
                                                platform,
                                                minOsVersion: null,
                                                requirements: []
                                            })
                                        }
                                    >
                                        <Plus className="mr-1 h-4 w-4" />
                                        <Icon className="mr-2 h-4 w-4" />
                                        {name}
                                    </Button>
                                );
                            })}
                        </div>
                    </div>

                    {profiles.map((profile) => (
                        <ProfileSummary
                            key={profile.platform}
                            profile={profile}
                            disabled={profilesDisabled}
                            onEdit={() => setEditing(profile)}
                            onRemove={() =>
                                setProfiles(
                                    profiles.filter(
                                        (p) => p.platform !== profile.platform
                                    )
                                )
                            }
                        />
                    ))}
                </SettingsSectionBody>
                <SettingsSectionFooter>
                    <Button
                        type="button"
                        onClick={onSave}
                        loading={saving}
                        disabled={
                            saving ||
                            (!paid && enabled) ||
                            (enabled && profiles.length === 0)
                        }
                    >
                        {t("saveSettings")}
                    </Button>
                </SettingsSectionFooter>
            </SettingsSection>

            {editing && (
                <ProfileCredenza
                    key={editing.platform}
                    profile={editing}
                    onClose={() => setEditing(null)}
                    onApply={applyProfile}
                />
            )}

            <Credenza open={confirmOpen} onOpenChange={setConfirmOpen}>
                <CredenzaContent
                    className={
                        preview?.devices.length ? "max-w-4xl" : undefined
                    }
                >
                    <CredenzaHeader>
                        <CredenzaTitle>
                            {t("devicePostureConfirmTitle")}
                        </CredenzaTitle>
                        <CredenzaDescription>
                            {t("devicePostureConfirmDescription")}
                        </CredenzaDescription>
                    </CredenzaHeader>
                    <CredenzaBody>
                        <p className="text-sm">
                            {preview
                                ? t("devicePostureConfirmCount", {
                                      blocked: preview.blockedDevices,
                                      total: preview.totalDevices
                                  })
                                : t("devicePostureConfirmUnknown")}
                            {preview &&
                                preview.devices.length > 0 &&
                                preview.devices.length <
                                    preview.blockedDevices &&
                                ` ${t("devicePostureConfirmPartial", {
                                    count: preview.devices.length
                                })}`}
                        </p>
                        {preview && preview.devices.length > 0 && (
                            <BlockedDevicesTable devices={preview.devices} />
                        )}
                    </CredenzaBody>
                    <CredenzaFooter>
                        <CredenzaClose asChild>
                            <Button variant="outline">{t("cancel")}</Button>
                        </CredenzaClose>
                        <Button
                            type="button"
                            onClick={() => startSaving(save)}
                            loading={saving}
                            disabled={saving}
                        >
                            {t("saveSettings")}
                        </Button>
                    </CredenzaFooter>
                </CredenzaContent>
            </Credenza>
        </SettingsContainer>
    );
}

function ProfileSummary({
    profile,
    disabled,
    onEdit,
    onRemove
}: {
    profile: DevicePostureProfile;
    disabled: boolean;
    onEdit: () => void;
    onRemove: () => void;
}) {
    const t = useTranslations();
    const { name, Icon } = PLATFORMS[profile.platform];

    return (
        <div className={cn("flex flex-col gap-2", disabled && "opacity-60")}>
            <SettingsSubsectionHeader>
                <SettingsSubsectionTitle className="flex items-center gap-2">
                    <Icon className="h-4 w-4" />
                    {name}
                </SettingsSubsectionTitle>
            </SettingsSubsectionHeader>
            <InfoSections cols={2} size="sm">
                <InfoSection>
                    <InfoSectionTitle>
                        {t("devicePostureMinVersion")}
                    </InfoSectionTitle>
                    <InfoSectionContent>
                        {profile.minOsVersion
                            ? formatMinOsVersion(
                                  profile.platform,
                                  profile.minOsVersion
                              )
                            : t("devicePostureAnyVersion")}
                    </InfoSectionContent>
                </InfoSection>
                <InfoSection>
                    <InfoSectionTitle>
                        {t("devicePostureRequiredChecks")}
                    </InfoSectionTitle>
                    <InfoSectionContent>
                        <span className="whitespace-normal">
                            {profile.requirements.length > 0
                                ? profile.requirements
                                      .map((key) => t(key))
                                      .join(", ")
                                : t("devicePostureNoChecks")}
                        </span>
                    </InfoSectionContent>
                </InfoSection>
            </InfoSections>
            <div className="flex items-center gap-2 pt-2">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={onEdit}
                >
                    {t("edit")}
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={onRemove}
                    aria-label={t("devicePostureRemoveOs", { name })}
                >
                    {t("devicePostureRemove")}
                </Button>
            </div>
        </div>
    );
}

function ProfileCredenza({
    profile,
    onClose,
    onApply
}: {
    profile: DevicePostureProfile;
    onClose: () => void;
    onApply: (profile: DevicePostureProfile) => void;
}) {
    const t = useTranslations();
    const { platform } = profile;
    const { name, versionExample } = PLATFORMS[platform];
    const keys = PLATFORM_POSTURE_KEYS[platform];

    const formSchema = z.object({
        minOsVersion: z
            .string()
            .nullable()
            .refine(
                (v) => v === null || parseTypedOsVersion(platform, v) !== null,
                {
                    message: t("devicePostureVersionInvalid", {
                        example: versionExample
                    })
                }
            ),
        requirements: z.array(z.enum(POSTURE_KEYS))
    });

    const form = useForm<z.infer<typeof formSchema>>({
        resolver: zodResolver(formSchema),
        defaultValues: {
            minOsVersion: profile.minOsVersion,
            requirements: profile.requirements
        }
    });

    function onSubmit(values: z.infer<typeof formSchema>) {
        onApply({
            platform,
            minOsVersion:
                values.minOsVersion === null
                    ? null
                    : parseTypedOsVersion(platform, values.minOsVersion),
            requirements: keys.filter((key) =>
                values.requirements.includes(key)
            )
        });
    }

    return (
        <Credenza open onOpenChange={(open) => !open && onClose()}>
            <CredenzaContent>
                <CredenzaHeader>
                    <CredenzaTitle>
                        {t("devicePostureEditTitle", { name })}
                    </CredenzaTitle>
                    <CredenzaDescription>
                        {t("devicePostureEditDescription", { name })}
                    </CredenzaDescription>
                </CredenzaHeader>
                <CredenzaBody>
                    <Form {...form}>
                        <form
                            id="device-posture-profile-form"
                            className="space-y-6"
                            onSubmit={form.handleSubmit(onSubmit)}
                        >
                            {supportsMinOsVersion(platform) && (
                                <FormField
                                    control={form.control}
                                    name="minOsVersion"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>
                                                {t("devicePostureMinVersion")}
                                            </FormLabel>
                                            <OsVersionSelect
                                                platform={platform}
                                                value={field.value}
                                                onChange={field.onChange}
                                                example={versionExample}
                                            />
                                            <FormDescription>
                                                {t(
                                                    "devicePostureMinVersionDescription"
                                                )}
                                            </FormDescription>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                            )}
                            {keys.length > 0 && (
                                <FormField
                                    control={form.control}
                                    name="requirements"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>
                                                {t(
                                                    "devicePostureRequiredChecks"
                                                )}
                                            </FormLabel>
                                            <div className="space-y-3 pt-1">
                                                {keys.map((key) => (
                                                    <CheckboxWithLabel
                                                        key={key}
                                                        id={`posture-${key}`}
                                                        label={t(key)}
                                                        checked={field.value.includes(
                                                            key
                                                        )}
                                                        onCheckedChange={(
                                                            checked
                                                        ) =>
                                                            field.onChange(
                                                                checked === true
                                                                    ? [
                                                                          ...field.value,
                                                                          key
                                                                      ]
                                                                    : field.value.filter(
                                                                          (k) =>
                                                                              k !==
                                                                              key
                                                                      )
                                                            )
                                                        }
                                                    />
                                                ))}
                                            </div>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                            )}
                        </form>
                    </Form>
                </CredenzaBody>
                <CredenzaFooter>
                    <CredenzaClose asChild>
                        <Button variant="outline">{t("cancel")}</Button>
                    </CredenzaClose>
                    <Button type="submit" form="device-posture-profile-form">
                        {t("done")}
                    </Button>
                </CredenzaFooter>
            </CredenzaContent>
        </Credenza>
    );
}
