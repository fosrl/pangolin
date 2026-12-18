"use client";

import {
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage
} from "@app/components/ui/form";
import { Input } from "@app/components/ui/input";
import { useTranslations } from "next-intl";
import { useFormContext } from "react-hook-form";
import { z } from "zod";

export type JumpcloudAPIFormValues = {
    jumpcloudClientId?: string;
    jumpcloudClientSecret?: string;
};

export const jumpcloudAPIFormFields = {
    jumpcloudClientId: z.string().optional(),
    jumpcloudClientSecret: z.string().optional()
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
    if (secretRequired && !data.jumpcloudClientSecret?.trim()) {
        ctx.addIssue({
            code: "custom",
            path: ["jumpcloudClientSecret"],
            message: t("idpClientSecretRequired")
        });
    }
}

/** API `apiConfig` payload. On update, an omitted secret keeps the stored one. */
export function buildJumpcloudIDPAPIConfig(data: JumpcloudAPIFormValues) {
    return {
        clientId: data.jumpcloudClientId?.trim() || undefined,
        clientSecret: data.jumpcloudClientSecret?.trim() || undefined
    };
}

type JumpcloudIDPAPIConfigFieldsProps = {
    /** A client secret is stored, the secret field becomes optional. */
    secretConfigured: boolean;
};

// Must be rendered inside the `<Form>` of a form with `JumpcloudAPIFormValues` fields.
export default function JumpcloudIDPAPIConfigFields({
    secretConfigured
}: JumpcloudIDPAPIConfigFieldsProps) {
    const t = useTranslations();
    const form = useFormContext<JumpcloudAPIFormValues>();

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
                        <FormLabel>
                            {t("idpJumpcloudServiceAccountClientSecret")}
                        </FormLabel>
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
                                secretConfigured
                                    ? "idpJumpcloudServiceAccountClientSecretConfigured"
                                    : "idpJumpcloudServiceAccountClientSecretDescription"
                            )}
                        </FormDescription>
                        <FormMessage />
                    </FormItem>
                )}
            />
        </div>
    );
}
