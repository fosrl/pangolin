"use client";

import LearnMoreLink from "@app/components/LearnMoreLink";
import {
    InfoSection,
    InfoSectionContent,
    InfoSectionTitle,
    InfoSections
} from "@app/components/InfoSection";
import { Button } from "@app/components/ui/button";
import {
    FormControl,
    FormField,
    FormItem,
    FormLabel,
    FormMessage
} from "@app/components/ui/form";
import { Input } from "@app/components/ui/input";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import type { LookupOrgIdpDirectoryUserResponse } from "@server/routers/orgIdp/types";
import type { AxiosResponse } from "axios";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import {
    useWatch,
    type FieldValues,
    type Path,
    type UseFormReturn
} from "react-hook-form";
import { z } from "zod";
import type { APIIntegrationVariant } from "@app/lib/idpApiConfig";

/**
 * How a IDP with API integration user is identified when added manually:
 * - `legacy`: the IdP still identifies users by email (pre-1.28).
 * - `id`: the permanent user ID must be entered.
 * - `lookup`: the ID, which can be filled in by looking the email up with the
 *   IdP API integration.
 */
export type IdpUserIdentifierMode = "legacy" | "id" | "lookup";

type IdpUserIdentityFieldsProps<TFieldValues extends FieldValues> = {
    /** A form with `userId`, `email` and `name` string fields. */
    form: Pick<
        UseFormReturn<TFieldValues>,
        "control" | "getValues" | "setValue" | "setError" | "clearErrors"
    >;
    mode: IdpUserIdentifierMode;
    variant: string | null | undefined;
    orgId: string;
    idpId: number;
};

type LookupState = {
    /** The email the result is for: editing the email clears it. */
    email: string;
    user: LookupOrgIdpDirectoryUserResponse;
};

/**
 * The user ID and email fields of a IDP with API integration user added manually. In
 * `lookup` mode, the email can be looked up in the directory: the match is
 * shown so the admin can check it's the right person, and its ID fills the
 * user ID field.
 */
export default function IdpUserIdentityFields<
    TFieldValues extends FieldValues
>({
    form,
    mode,
    variant,
    orgId,
    idpId
}: IdpUserIdentityFieldsProps<TFieldValues>) {
    const t = useTranslations();
    const { env } = useEnvContext();
    const api = createApiClient({ env });

    const userIdName = "userId" as Path<TFieldValues>;
    const emailName = "email" as Path<TFieldValues>;
    const nameName = "name" as Path<TFieldValues>;

    const [lookup, setLookup] = useState<LookupState | null>(null);
    const [lookingUp, setLookingUp] = useState(false);

    const email = (useWatch({ control: form.control, name: emailName }) ??
        "") as string;
    const userId = useWatch({ control: form.control, name: userIdName });

    // the result is only valid for the email it was looked up with
    useEffect(() => {
        if (!lookup || lookup.email === email.trim().toLowerCase()) {
            return;
        }
        if (form.getValues(userIdName) === lookup.user.username) {
            form.setValue(userIdName, "" as never);
        }
        setLookup(null);
    }, [email]);

    async function lookUp() {
        const value = email.trim().toLowerCase();
        if (!z.email().safeParse(value).success) {
            form.setError(emailName, { message: t("emailInvalid") });
            return;
        }
        form.clearErrors(emailName);

        setLookingUp(true);
        try {
            const res = await api.get<
                AxiosResponse<LookupOrgIdpDirectoryUserResponse>
            >(`/org/${orgId}/idp/${idpId}/directory-user`, {
                params: { email: value }
            });
            const user = res.data.data;
            setLookup({ email: value, user });
            form.setValue(userIdName, user.username as never, {
                shouldValidate: true
            });
            if (!form.getValues(nameName) && user.name) {
                form.setValue(nameName, user.name as never);
            }
        } catch (e) {
            setLookup(null);
            form.setError(emailName, {
                message: formatAxiosError(e, t("idpUserLookupError"))
            });
        } finally {
            setLookingUp(false);
        }
    }

    const idpDescription = {
        azure: t("idpUserIdAzureDescription"),
        google: t("idpUserIdGoogleDescription"),
        okta: t("idpUserIdOktaDescription")
    } satisfies Record<APIIntegrationVariant, string>;

    const userIdField = mode !== "legacy" && (
        <FormField
            control={form.control}
            name={userIdName}
            render={({ field }) => (
                <FormItem>
                    <FormLabel>{t("idpUserId")}</FormLabel>
                    <FormControl>
                        <Input {...field} value={field.value ?? ""} />
                    </FormControl>
                    <p className="text-sm text-muted-foreground mt-1">
                        {!!variant
                            ? idpDescription[variant as APIIntegrationVariant]
                            : ""}{" "}
                        {mode === "lookup"
                            ? t("idpUserIdLookupDescription")
                            : t("idpUserIdNoLookupDescription")}{" "}
                        <LearnMoreLink href="/manage/identity-providers/manual-provisioning#add-a-user" />
                    </p>
                    <FormMessage />
                </FormItem>
            )}
        />
    );

    const emailField = (
        <FormField
            control={form.control}
            name={emailName}
            render={({ field }) => (
                <FormItem>
                    <FormLabel>
                        {mode === "legacy" ? t("email") : t("emailOptional")}
                    </FormLabel>
                    <div className="flex gap-2">
                        <FormControl>
                            <Input {...field} value={field.value ?? ""} />
                        </FormControl>
                        {mode === "lookup" && (
                            <Button
                                type="button"
                                variant="outline"
                                onClick={lookUp}
                                loading={lookingUp}
                                disabled={lookingUp || !email.trim()}
                            >
                                {t("idpUserLookup")}
                            </Button>
                        )}
                    </div>
                    <FormMessage />
                </FormItem>
            )}
        />
    );

    if (mode !== "lookup") {
        return (
            <>
                {userIdField}
                {emailField}
            </>
        );
    }

    return (
        <>
            {emailField}

            {/* hidden once the ID is edited: it no longer describes the user added */}
            {lookup && userId === lookup.user.username && (
                <div className="space-y-2">
                    <InfoSections cols={3} size="sm">
                        <InfoSection>
                            <InfoSectionTitle>{t("name")}</InfoSectionTitle>
                            <InfoSectionContent>
                                {lookup.user.name || "-"}
                            </InfoSectionContent>
                        </InfoSection>
                        <InfoSection>
                            <InfoSectionTitle>{t("email")}</InfoSectionTitle>
                            <InfoSectionContent>
                                {lookup.user.email || "-"}
                            </InfoSectionContent>
                        </InfoSection>
                        <InfoSection>
                            <InfoSectionTitle>
                                {t("idpUserId")}
                            </InfoSectionTitle>
                            <InfoSectionContent>
                                {lookup.user.username}
                            </InfoSectionContent>
                        </InfoSection>
                    </InfoSections>
                    {!lookup.user.enabled && (
                        <p className="text-sm text-yellow-600 dark:text-yellow-500">
                            {t("idpUserLookupDisabled")}
                        </p>
                    )}
                    {lookup.user.alreadyInOrg && (
                        <p className="text-sm text-destructive">
                            {t("idpUserLookupAlreadyInOrg")}
                        </p>
                    )}
                </div>
            )}

            {userIdField}
        </>
    );
}
