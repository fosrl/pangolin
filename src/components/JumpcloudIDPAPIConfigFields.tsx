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
import { InfoIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import { Alert, AlertDescription } from "./ui/alert";

export type JumpcloudAPIFormValues = {
    jumpcloudClientId?: string;
    jumpcloudClientSecret?: string;
    /** Remove the stored secret on save. A new secret in the field replaces it anyway. */
    jumpcloudRemoveClientSecret?: boolean;
    jumpcloudOrgId?: string;
};

export const jumpcloudAPIFormFields = {
    jumpcloudClientId: z.string().optional(),
    jumpcloudClientSecret: z.string().optional(),
    jumpcloudRemoveClientSecret: z.boolean().optional(),
    jumpcloudOrgId: z.string().optional()
};

/** `superRefine` body for forms including `jumpcloudAPIFormFields`. */
export function refineJumpcloudAPIFields(
    data: JumpcloudAPIFormValues & { apiIntegrationEnabled?: boolean },
    ctx: z.RefinementCtx,
    {
        secretRequired,
        t
    }: { secretRequired: boolean; t: ReturnType<typeof useTranslations> }
) {
    if (!data.apiIntegrationEnabled) return;

    if (!data.jumpcloudClientId?.trim()) {
        ctx.addIssue({
            code: "custom",
            path: ["jumpcloudClientId"],
            message: t("idpClientIdRequired")
        });
    }
    // a removed secret must be replaced while the integration stays on
    if (
        (secretRequired || data.jumpcloudRemoveClientSecret) &&
        !data.jumpcloudClientSecret?.trim()
    ) {
        ctx.addIssue({
            code: "custom",
            path: ["jumpcloudClientSecret"],
            message: t("idpClientSecretRequired")
        });
    }
}

/**
 * API `apiConfig` payload. On update, an omitted secret keeps the stored one and
 * a `null` secret removes it (which clears the stored config).
 */
export function buildJumpcloudIDPAPIConfig(
    data: JumpcloudAPIFormValues & { apiIntegrationEnabled?: boolean }
) {
    const secret = data.jumpcloudClientSecret?.trim();
    const removedSecret =
        !secret && data.jumpcloudRemoveClientSecret ? null : undefined;
    // the fields are hidden while the integration is off: only a removal is sent
    if (!data.apiIntegrationEnabled) {
        return removedSecret === null ? { clientSecret: null } : undefined;
    }
    return {
        clientId: data.jumpcloudClientId?.trim() || undefined,
        clientSecret: secret || removedSecret,
        orgId: data.jumpcloudOrgId?.trim() || undefined
    };
}

type JumpcloudIDPAPIConfigFieldsProps = {
    /** Service account client ID of the stored config, the secret field becomes optional when set. */
    configuredClientId?: string;
};

// Must be rendered inside the `<Form>` of a form with `JumpcloudAPIFormValues` fields.
export default function JumpcloudIDPAPIConfigFields({
    configuredClientId: clientIdConfigured
}: JumpcloudIDPAPIConfigFieldsProps) {
    const t = useTranslations();
    const form = useFormContext<JumpcloudAPIFormValues>();
    const removeSecret = useWatch({
        control: form.control,
        name: "jumpcloudRemoveClientSecret"
    });
    // a saved secret hides the input until "Replace" (or "Remove", to enter another)
    const [replacing, setReplacing] = useState(false);
    useEffect(() => {
        // saved (or removed): back to the notice
        setReplacing(false);
    }, [clientIdConfigured]);
    const showSecretInput =
        !clientIdConfigured || replacing || Boolean(removeSecret);

    function setRemoveSecret(remove: boolean) {
        form.setValue("jumpcloudRemoveClientSecret", remove, {
            shouldValidate: true
        });
        if (!remove) {
            form.setValue("jumpcloudClientSecret", "");
            form.clearErrors("jumpcloudClientSecret");
        }
    }

    function cancelReplace() {
        setReplacing(false);
        form.setValue("jumpcloudClientSecret", "");
        form.clearErrors("jumpcloudClientSecret");
    }

    return (
        <div className="space-y-4">
            <FormField
                control={form.control}
                name="jumpcloudClientId"
                render={({ field }) => (
                    <FormItem>
                        <FormLabel>
                            {t("idpJumpcloudServiceAccountClientId")}
                        </FormLabel>
                        <FormControl>
                            <Input
                                {...field}
                                value={field.value ?? ""}
                                autoComplete="off"
                            />
                        </FormControl>
                        <FormDescription>
                            {t("idpJumpcloudServiceAccountClientIdDescription")}
                        </FormDescription>
                        <FormMessage />
                    </FormItem>
                )}
            />

            <FormField
                control={form.control}
                name="jumpcloudClientSecret"
                render={({ field }) => (
                    <FormItem>
                        <div className="flex items-center justify-between">
                            <FormLabel>
                                {t("idpJumpcloudServiceAccountClientSecret")}
                            </FormLabel>
                            {replacing && !removeSecret && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={cancelReplace}
                                >
                                    {t("cancel")}
                                </Button>
                            )}
                        </div>

                        {clientIdConfigured &&
                            (removeSecret ? (
                                <Alert variant="warning">
                                    <AlertDescription className="flex items-center justify-between gap-3">
                                        <span>
                                            {t(
                                                "idpJumpcloudServiceAccountClientSecretRemoved"
                                            )}
                                        </span>
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            onClick={() =>
                                                setRemoveSecret(false)
                                            }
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
                                                    ? "idpJumpcloudServiceAccountClientSecretReplacing"
                                                    : "idpJumpcloudServiceAccountClientSecretConfigured",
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
                                                        setRemoveSecret(true)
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

                        {showSecretInput && (
                            <>
                                <FormControl>
                                    <Input
                                        {...field}
                                        value={field.value ?? ""}
                                        type="password"
                                        autoComplete="new-password"
                                    />
                                </FormControl>
                                <FormDescription>
                                    {t(
                                        "idpJumpcloudServiceAccountClientSecretDescription"
                                    )}
                                </FormDescription>
                            </>
                        )}

                        <FormMessage />
                    </FormItem>
                )}
            />

            <FormField
                control={form.control}
                name="jumpcloudOrgId"
                render={({ field }) => (
                    <FormItem>
                        <FormLabel>{t("idpJumpcloudOrgId")}</FormLabel>
                        <FormControl>
                            <Input
                                {...field}
                                value={field.value ?? ""}
                                autoComplete="off"
                            />
                        </FormControl>
                        <FormDescription>
                            {t("idpJumpcloudOrgIdDescription")}
                        </FormDescription>
                        <FormMessage />
                    </FormItem>
                )}
            />
        </div>
    );
}
