"use client";

import { Button } from "@app/components/ui/button";
import {
    FormControl,
    FormDescription,
    FormItem,
    FormLabel,
    FormMessage
} from "@app/components/ui/form";
import { Input } from "@app/components/ui/input";
import { Textarea } from "@app/components/ui/textarea";
import type { AiProviderAuthType } from "@app/lib/aiProviderDefaults";
import { authTypeUsesJsonCredential } from "@app/lib/aiProviderFormSchema";
import { InfoIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Alert, AlertDescription } from "./ui/alert";

/** A JSON credential already saved for the provider's current auth type. */
export type StoredAiProviderCredential = {
    // AWS: last 4 characters of the access key ID. Google: the service
    // account's client_email. Null when it couldn't be read.
    identifier: string | null;
};

/**
 * The provider's API key field. For the auth types that take a JSON
 * credential (AWS SigV4, Google service account) it is a multiline field
 * that is never filled with the saved credential: like the Google
 * directory sync key, a saved one shows as a notice with Replace, and a
 * blank field keeps it.
 */
export function AiProviderApiKeyFormItem({
    authType,
    value,
    onChange,
    stored
}: {
    authType: AiProviderAuthType;
    value: string | undefined;
    onChange: (value: string) => void;
    stored?: StoredAiProviderCredential | null;
}) {
    const t = useTranslations();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [replacing, setReplacing] = useState(false);
    useEffect(() => {
        // saved, or a different auth type: back to the notice
        setReplacing(false);
    }, [stored?.identifier, authType]);

    if (!authTypeUsesJsonCredential(authType)) {
        return (
            <FormItem>
                <FormLabel>{t("aiProviderApiKey")}</FormLabel>
                <FormControl>
                    <Input
                        type="password"
                        autoComplete="new-password"
                        value={value ?? ""}
                        onChange={(e) => onChange(e.target.value)}
                    />
                </FormControl>
                <FormDescription>
                    {t("aiProviderApiKeyDescription")}
                </FormDescription>
                <FormMessage />
            </FormItem>
        );
    }

    const isAws = authType === "aws-sigv4";
    const showInput = !stored || replacing;
    // Google hands out a JSON key file; AWS keys are pasted.
    const canUpload = !isAws;

    function cancelReplace() {
        setReplacing(false);
        onChange("");
    }

    const em = (children: React.ReactNode) => (
        <strong className="text-primary font-medium">{children}</strong>
    );
    let notice: React.ReactNode = null;
    if (stored) {
        if (!stored.identifier) {
            notice = t(
                replacing
                    ? "aiProviderCredentialReplacing"
                    : "aiProviderCredentialConfigured"
            );
        } else if (isAws) {
            notice = t.rich(
                replacing
                    ? "aiProviderCredentialAwsReplacing"
                    : "aiProviderCredentialAwsConfigured",
                { id: stored.identifier, em }
            );
        } else {
            notice = t.rich(
                replacing
                    ? "aiProviderCredentialGoogleReplacing"
                    : "aiProviderCredentialGoogleConfigured",
                { email: stored.identifier, em }
            );
        }
    }

    return (
        <FormItem>
            <div className="flex items-center justify-between">
                <FormLabel>
                    {isAws
                        ? t("aiProviderCredentialAws")
                        : t("aiProviderCredentialGoogle")}
                </FormLabel>
                {showInput && (
                    <div className="flex gap-2">
                        {replacing && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={cancelReplace}
                            >
                                {t("cancel")}
                            </Button>
                        )}
                        {canUpload && (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => fileInputRef.current?.click()}
                            >
                                {t("aiProviderCredentialUpload")}
                            </Button>
                        )}
                    </div>
                )}
                {canUpload && (
                    <input
                        ref={fileInputRef}
                        type="file"
                        accept="application/json,.json"
                        className="hidden"
                        onChange={async (e) => {
                            const file = e.target.files?.[0];
                            e.target.value = "";
                            if (!file) return;
                            onChange(await file.text());
                        }}
                    />
                )}
            </div>

            {stored && (
                <Alert>
                    <InfoIcon className="h-4 w-4" />
                    <AlertDescription className="flex items-center justify-between gap-3">
                        <span>{notice}</span>
                        {!replacing && (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="flex-none"
                                onClick={() => setReplacing(true)}
                            >
                                {t("aiProviderCredentialReplace")}
                            </Button>
                        )}
                    </AlertDescription>
                </Alert>
            )}

            {showInput && (
                <>
                    <FormControl>
                        <Textarea
                            rows={6}
                            autoComplete="off"
                            spellCheck={false}
                            className="font-mono text-xs"
                            placeholder={
                                isAws
                                    ? '{ "accessKeyId": "AKIA...", "secretAccessKey": "...", "region": "us-east-1" }'
                                    : '{ "type": "service_account", ... }'
                            }
                            value={value ?? ""}
                            onChange={(e) => onChange(e.target.value)}
                        />
                    </FormControl>
                    <FormDescription>
                        {isAws
                            ? t("aiProviderCredentialAwsDescription")
                            : t("aiProviderCredentialGoogleDescription")}
                    </FormDescription>
                </>
            )}
            <FormMessage />
        </FormItem>
    );
}
