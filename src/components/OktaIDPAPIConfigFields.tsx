"use client";

import { Button } from "@app/components/ui/button";
import {
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage
} from "@app/components/ui/form";
import { Input } from "@app/components/ui/input";
import { Textarea } from "@app/components/ui/textarea";
import { oktaIDPAPIConfigSchema } from "@app/lib/idpApiConfig";
import { InfoIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import { Alert, AlertDescription } from "./ui/alert";

export type OktaIDPAPIConfigFormValues = {
    oktaClientId?: string;
    oktaPrivateKey?: string;
    /** Remove the stored key on save (edit pages). A new key in the field replaces it anyway. */
    oktaRemovePrivateKey?: boolean;
    oktaKeyId?: string;
};

export const oktaIDPAPIConfigFormFields = {
    oktaClientId: z.string().optional(),
    oktaPrivateKey: z.string().optional(),
    oktaRemovePrivateKey: z.boolean().optional(),
    oktaKeyId: z.string().optional()
};

const privateKeySchema = oktaIDPAPIConfigSchema.shape.privateKey;

/** `superRefine` body for forms including `oktaIDPAPIConfigFormFields`. */
export function refineOktaIDPAPIConfigFields(
    data: OktaIDPAPIConfigFormValues & { apiIntegrationEnabled?: boolean },
    ctx: z.RefinementCtx,
    {
        keyRequired,
        t
    }: { keyRequired: boolean; t: ReturnType<typeof useTranslations> }
) {
    if (!data.apiIntegrationEnabled) return;

    if (!data.oktaClientId?.trim()) {
        ctx.addIssue({
            code: "custom",
            path: ["oktaClientId"],
            message: t("idpOktaApiClientIdRequired")
        });
    }

    const rawKey = data.oktaPrivateKey?.trim();
    if (rawKey) {
        if (!privateKeySchema.safeParse(rawKey).success) {
            ctx.addIssue({
                code: "custom",
                path: ["oktaPrivateKey"],
                message: t("idpOktaPrivateKeyInvalid")
            });
        }
    } else if (keyRequired || data.oktaRemovePrivateKey) {
        // a removed key must be replaced while the integration stays on
        ctx.addIssue({
            code: "custom",
            path: ["oktaPrivateKey"],
            message: t("idpOktaPrivateKeyRequired")
        });
    }
}

/**
 * API `apiConfig` payload. On update, an omitted key keeps the stored one and a
 * `null` key removes it (which clears the stored config).
 */
export function buildOktaIDPAPIConfig(data: OktaIDPAPIConfigFormValues) {
    const rawKey = data.oktaPrivateKey?.trim();
    return {
        clientId: data.oktaClientId?.trim() || undefined,
        privateKey: rawKey
            ? rawKey
            : data.oktaRemovePrivateKey
              ? null
              : undefined,
        keyId: data.oktaKeyId?.trim() || undefined
    };
}

type OktaIDPAPIConfigFieldsProps = {
    /** Service app client ID of the stored config, the key field becomes optional when set. */
    configuredClientId?: string;
};

// Must be rendered inside the `<Form>` of a form with `OktaIDPAPIConfigFormValues` fields.
export default function OktaIDPAPIConfigFields({
    configuredClientId: clientIdConfigured
}: OktaIDPAPIConfigFieldsProps) {
    const t = useTranslations();
    const form = useFormContext<OktaIDPAPIConfigFormValues>();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const removeKey = useWatch({
        control: form.control,
        name: "oktaRemovePrivateKey"
    });
    // a saved key hides the input until "Replace" (or "Remove", to paste another)
    const [replacing, setReplacing] = useState(false);
    useEffect(() => {
        // saved (or removed): back to the notice
        setReplacing(false);
    }, [clientIdConfigured]);
    const showKeyInput = !clientIdConfigured || replacing || Boolean(removeKey);

    function setRemoveKey(remove: boolean) {
        form.setValue("oktaRemovePrivateKey", remove, {
            shouldValidate: true
        });
        if (!remove) {
            form.setValue("oktaPrivateKey", "");
            form.clearErrors("oktaPrivateKey");
        }
    }

    function cancelReplace() {
        setReplacing(false);
        form.setValue("oktaPrivateKey", "");
        form.clearErrors("oktaPrivateKey");
    }

    return (
        <div className="space-y-4">
            <FormField
                control={form.control}
                name="oktaClientId"
                render={({ field }) => (
                    <FormItem>
                        <FormLabel>{t("idpOktaApiClientId")}</FormLabel>
                        <FormControl>
                            <Input {...field} value={field.value ?? ""} />
                        </FormControl>
                        <FormDescription>
                            {t("idpOktaApiClientIdDescription")}
                        </FormDescription>
                        <FormMessage />
                    </FormItem>
                )}
            />

            <FormField
                control={form.control}
                name="oktaPrivateKey"
                render={({ field }) => (
                    <FormItem>
                        <div className="flex items-center justify-between">
                            <FormLabel>{t("idpOktaPrivateKey")}</FormLabel>
                            {showKeyInput && (
                                <div className="flex gap-2">
                                    {replacing && !removeKey && (
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            onClick={cancelReplace}
                                        >
                                            {t("cancel")}
                                        </Button>
                                    )}
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        onClick={() =>
                                            fileInputRef.current?.click()
                                        }
                                    >
                                        {t("idpOktaPrivateKeyUpload")}
                                    </Button>
                                </div>
                            )}
                            <input
                                ref={fileInputRef}
                                type="file"
                                accept=".pem,.key,application/x-pem-file"
                                className="hidden"
                                onChange={async (e) => {
                                    const file = e.target.files?.[0];
                                    e.target.value = "";
                                    if (!file) return;
                                    form.setValue(
                                        "oktaPrivateKey",
                                        await file.text(),
                                        { shouldValidate: true }
                                    );
                                }}
                            />
                        </div>

                        {clientIdConfigured &&
                            (removeKey ? (
                                <Alert variant="warning">
                                    <AlertDescription className="flex items-center justify-between gap-3">
                                        <span>
                                            {t("idpOktaPrivateKeyRemoved")}
                                        </span>
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            onClick={() => setRemoveKey(false)}
                                        >
                                            {t(
                                                "idpGoogleServiceAccountKeyUndoRemove"
                                            )}
                                        </Button>
                                    </AlertDescription>
                                </Alert>
                            ) : (
                                <Alert>
                                    <InfoIcon className="h-4 w-4" />
                                    <AlertDescription className="flex items-center justify-between gap-3">
                                        <span>
                                            {t.rich(
                                                replacing
                                                    ? "idpOktaPrivateKeyReplacing"
                                                    : "idpOktaPrivateKeyConfigured",
                                                {
                                                    clientId:
                                                        clientIdConfigured,
                                                    code: (children) => (
                                                        <code className="border rounded-md border-border bg-muted inline px-1 text-primary break-all">
                                                            {children}
                                                        </code>
                                                    )
                                                }
                                            )}
                                        </span>
                                        {!replacing && (
                                            <div className="flex flex-none gap-2">
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    size="sm"
                                                    onClick={() =>
                                                        setReplacing(true)
                                                    }
                                                >
                                                    {t(
                                                        "idpGoogleServiceAccountKeyReplace"
                                                    )}
                                                </Button>
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    size="sm"
                                                    onClick={() =>
                                                        setRemoveKey(true)
                                                    }
                                                >
                                                    {t(
                                                        "idpGoogleServiceAccountKeyRemove"
                                                    )}
                                                </Button>
                                            </div>
                                        )}
                                    </AlertDescription>
                                </Alert>
                            ))}

                        {showKeyInput && (
                            <>
                                <FormControl>
                                    <Textarea
                                        {...field}
                                        value={field.value ?? ""}
                                        rows={6}
                                        className="font-mono text-xs"
                                        placeholder="-----BEGIN PRIVATE KEY-----"
                                        autoComplete="off"
                                        spellCheck={false}
                                    />
                                </FormControl>
                                <FormDescription>
                                    {t("idpOktaPrivateKeyDescription")}
                                </FormDescription>
                            </>
                        )}

                        <FormMessage />
                    </FormItem>
                )}
            />

            <FormField
                control={form.control}
                name="oktaKeyId"
                render={({ field }) => (
                    <FormItem>
                        <FormLabel>{t("idpOktaKeyId")}</FormLabel>
                        <FormControl>
                            <Input {...field} value={field.value ?? ""} />
                        </FormControl>
                        <FormDescription>
                            {t("idpOktaKeyIdDescription")}
                        </FormDescription>
                        <FormMessage />
                    </FormItem>
                )}
            />
        </div>
    );
}
