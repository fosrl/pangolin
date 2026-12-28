"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { AxiosResponse } from "axios";
import { Timestamp } from "@app/components/Timestamp";
import { useTranslations } from "next-intl";
import { Button } from "@app/components/ui/button";
import ConfirmDeleteDialog from "@app/components/ConfirmDeleteDialog";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { toast } from "@app/hooks/useToast";
import CopyTextBox from "@app/components/CopyTextBox";
import CopyToClipboard from "@app/components/CopyToClipboard";
import { AiClientConfigSection } from "@app/components/ai-client-config/AiClientConfigSection";
import {
    AttributedKeyBudgets,
    PersonalKeyBudgets
} from "@app/components/MyAiBudgets";
import {
    SettingsContainer,
    SettingsFormCell,
    SettingsFormGrid,
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionHeader,
    SettingsSectionTitle as SectionTitle
} from "@app/components/Settings";
import { useMyVirtualApiKeySecret } from "@app/hooks/useMyVirtualApiKeySecret";
import type {
    ListMyVirtualApiKeysResponse,
    RotateMyVirtualApiKeyResponse,
    VirtualApiKeyWithResources
} from "@server/routers/virtualApiKey/types";
import { formatVirtualApiKeyPreview } from "@app/lib/virtualApiKeyFormat";

type UserVirtualApiKeysProps = {
    orgId: string;
    initialData: ListMyVirtualApiKeysResponse;
    /** The resource's niceId, when this page is scoped to a single resource. */
    resourceNiceId?: string;
    /** The resource's real access URL, when known; falls back to a placeholder otherwise. */
    endpoint?: string;
};

function OwnedKeySecret({
    orgId,
    virtualApiKeyId,
    lastChars
}: {
    orgId: string;
    virtualApiKeyId: string;
    lastChars: string;
}) {
    const t = useTranslations();
    const preview = formatVirtualApiKeyPreview(virtualApiKeyId, lastChars);
    const { credential, revealed, loading, getCopyText, revealSecret } =
        useMyVirtualApiKeySecret(orgId, virtualApiKeyId);
    const displayValue = revealed && credential ? credential : preview;

    return (
        <div className="flex items-center gap-3 min-w-0">
            <div className="min-w-0 flex-1">
                <CopyToClipboard
                    text={displayValue}
                    displayText={displayValue}
                    getCopyText={getCopyText}
                />
            </div>
            {!revealed ? (
                <Button
                    variant="link"
                    size="sm"
                    className="shrink-0 px-0 h-auto"
                    loading={loading}
                    onClick={revealSecret}
                >
                    {t("myVirtualApiKeysRevealSecret")}
                </Button>
            ) : null}
        </div>
    );
}

function IdentityKeyCenterpiece({
    orgId,
    virtualApiKeyId,
    keyName,
    lastChars,
    resourceName,
    secret
}: {
    orgId: string;
    virtualApiKeyId: string;
    keyName: string | null;
    lastChars: string;
    resourceName?: string | null;
    secret: ReturnType<typeof useMyVirtualApiKeySecret>;
}) {
    const t = useTranslations();
    const env = useEnvContext();
    const router = useRouter();
    const queryClient = useQueryClient();
    const [rotateOpen, setRotateOpen] = useState(false);
    const [currentLastChars, setCurrentLastChars] = useState(lastChars);
    const preview = formatVirtualApiKeyPreview(
        virtualApiKeyId,
        currentLastChars
    );
    const { credential, revealed, loading, getCopyText, revealSecret } = secret;
    const displayValue = revealed && credential ? credential : preview;
    const headline = resourceName
        ? t("myVirtualApiKeysIdentityResourceHeadline", { resourceName })
        : t("myVirtualApiKeysIdentityHeadline");
    const description = resourceName
        ? t("myVirtualApiKeysIdentityResourceDescription", { resourceName })
        : t("myVirtualApiKeysIdentityDescription");

    async function rotateKey() {
        let rotated: RotateMyVirtualApiKeyResponse;
        try {
            const res = await createApiClient(env).post<
                AxiosResponse<RotateMyVirtualApiKeyResponse>
            >(`/org/${orgId}/my-virtual-api-keys/rotate`);
            rotated = res.data.data;
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("myVirtualApiKeysRotateError"),
                description: formatAxiosError(
                    e,
                    t("myVirtualApiKeysRotateErrorDescription")
                )
            });
            // Rethrow so the dialog stays open.
            throw e;
        }

        const { virtualApiKey } = rotated;
        if (virtualApiKey.secret) {
            secret.setSecret(virtualApiKey.secret);
        }
        setCurrentLastChars(virtualApiKey.lastChars);
        queryClient.invalidateQueries({
            queryKey: ["ORG", orgId, "LAUNCHER", "MY_VIRTUAL_API_KEYS"]
        });
        router.refresh();
        toast({
            title: t("myVirtualApiKeysRotateSuccess"),
            description: t("myVirtualApiKeysRotateSuccessDescription")
        });
    }

    return (
        <div className="flex flex-col items-center text-center py-10 md:py-14 px-4">
            <h2 className="text-2xl font-semibold tracking-tight max-w-xl">
                {headline}
            </h2>
            <p className="mt-3 text-muted-foreground max-w-lg text-sm">
                {description}
            </p>
            <div className="mt-8 w-full max-w-2xl rounded-lg border bg-card p-4 md:p-6">
                <div className="[&_pre]:text-base [&_code]:font-mono [&_code]:tracking-wide">
                    <CopyTextBox
                        text={displayValue}
                        getCopyText={getCopyText}
                        wrapText={false}
                        centered
                    />
                </div>
                <div className="mt-3 flex justify-center gap-6">
                    {!revealed ? (
                        <Button
                            variant="link"
                            className="px-0 h-auto"
                            loading={loading}
                            onClick={revealSecret}
                        >
                            {t("myVirtualApiKeysRevealSecret")}
                        </Button>
                    ) : null}
                    <Button
                        variant="link"
                        className="px-0 h-auto text-muted-foreground"
                        onClick={() => setRotateOpen(true)}
                    >
                        {t("myVirtualApiKeysRotate")}
                    </Button>
                </div>
                <PersonalKeyBudgets
                    orgId={orgId}
                    virtualApiKeyId={virtualApiKeyId}
                    className="mt-4 border-t pt-6"
                />
            </div>
            <ConfirmDeleteDialog
                open={rotateOpen}
                setOpen={setRotateOpen}
                title={t("myVirtualApiKeysRotateTitle")}
                dialog={
                    <div className="space-y-2">
                        <p>{t("myVirtualApiKeysRotateDescription")}</p>
                    </div>
                }
                warningText={t("myVirtualApiKeysRotateWarning")}
                buttonText={t("myVirtualApiKeysRotate")}
                string={keyName || preview}
                onConfirm={rotateKey}
            />
        </div>
    );
}

function ManualKeyRow({
    orgId,
    keyRow
}: {
    orgId: string;
    keyRow: VirtualApiKeyWithResources;
}) {
    const t = useTranslations();

    return (
        <div className="flex flex-col gap-3 border rounded-md p-4">
            <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-medium truncate">
                        {keyRow.name || t("myVirtualApiKeysUnnamed")}
                    </p>
                </div>
                {keyRow.description ? (
                    <p className="text-sm text-muted-foreground">
                        {keyRow.description}
                    </p>
                ) : null}
                <div className="pt-1">
                    <OwnedKeySecret
                        orgId={orgId}
                        virtualApiKeyId={keyRow.virtualApiKeyId}
                        lastChars={keyRow.lastChars}
                    />
                </div>
                <p className="text-xs text-muted-foreground">
                    {t("created")} <Timestamp value={keyRow.createdAt} />
                </p>
            </div>
            <AttributedKeyBudgets
                orgId={orgId}
                virtualApiKeyId={keyRow.virtualApiKeyId}
                className="border-t pt-3"
            />
        </div>
    );
}

export default function UserVirtualApiKeys({
    orgId,
    initialData,
    resourceNiceId,
    endpoint
}: UserVirtualApiKeysProps) {
    const t = useTranslations();
    const resourceName = initialData.resourceName;
    const identitySecret = useMyVirtualApiKeySecret(
        orgId,
        initialData.userKey.virtualApiKeyId
    );

    return (
        <>
            <SettingsContainer>
                <IdentityKeyCenterpiece
                    orgId={orgId}
                    virtualApiKeyId={initialData.userKey.virtualApiKeyId}
                    keyName={initialData.userKey.name}
                    lastChars={initialData.userKey.lastChars}
                    resourceName={resourceName}
                    secret={identitySecret}
                />

                {initialData.manualKeys.length > 0 ? (
                    <SettingsSection>
                        <SettingsSectionHeader>
                            <SectionTitle>
                                {t("myVirtualApiKeysManualTitle")}
                            </SectionTitle>
                            <SettingsSectionDescription>
                                {resourceName
                                    ? t(
                                          "myVirtualApiKeysManualResourceDescription",
                                          { resourceName }
                                      )
                                    : t("myVirtualApiKeysManualDescription")}
                            </SettingsSectionDescription>
                        </SettingsSectionHeader>
                        <SettingsSectionBody>
                            <SettingsFormGrid>
                                {initialData.manualKeys.map((keyRow) => (
                                    <SettingsFormCell
                                        key={keyRow.virtualApiKeyId}
                                        span="half"
                                    >
                                        <ManualKeyRow
                                            orgId={orgId}
                                            keyRow={keyRow}
                                        />
                                    </SettingsFormCell>
                                ))}
                            </SettingsFormGrid>
                        </SettingsSectionBody>
                    </SettingsSection>
                ) : null}

                <AiClientConfigSection
                    layout="wide"
                    endpoint={
                        endpoint ?? t("aiClientConfigEndpointPlaceholder")
                    }
                    auth={{
                        mode: "keyed",
                        getKeyText: identitySecret.getCopyText
                    }}
                    resourceNiceId={resourceNiceId}
                />
            </SettingsContainer>
        </>
    );
}
