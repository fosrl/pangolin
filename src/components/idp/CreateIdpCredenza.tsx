"use client";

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
import { OidcIdpProviderTypeSelect } from "@app/components/idp/OidcIdpProviderTypeSelect";
import { Button } from "@app/components/ui/button";
import {
    Form,
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage
} from "@app/components/ui/form";
import { Input } from "@app/components/ui/input";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import type { IDPAPIVariant } from "@app/lib/idpApiConfig";
import { zodResolver } from "@hookform/resolvers/zod";
import type { AxiosResponse } from "axios";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useCallback, useTransition } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";

const FORM_ID = "create-idp-form";

type CreateIdpCredenzaProps = {
    /** Creates an org IdP for this org; a global IdP when unset. */
    orgId?: string;
    open: boolean;
    setOpen: (open: boolean) => void;
};

/**
 * Creates an IdP from just a name and type, then opens its OAuth tab to set the
 * client (the server fills in the type's endpoints and claim paths).
 */
export default function CreateIdpCredenza({
    orgId,
    open,
    setOpen
}: CreateIdpCredenzaProps) {
    const t = useTranslations();
    const router = useRouter();
    const api = createApiClient(useEnvContext());
    const [loading, startTransition] = useTransition();

    const schema = z.object({
        name: z.string().min(2, { message: t("nameMin", { len: 2 }) }),
        type: z.enum(["oidc", "google", "azure", "okta", "jumpcloud"])
    });
    type Values = z.infer<typeof schema>;
    const form = useForm<Values>({
        resolver: zodResolver(schema),
        defaultValues: { name: "", type: "oidc" }
    });
    const type = useWatch({ control: form.control, name: "type" });
    // stable: the type select resets google/azure when templates are hidden
    const onTypeChange = useCallback(
        (next: IDPAPIVariant) => form.setValue("type", next),
        [form]
    );

    function onSubmit(values: Values) {
        startTransition(async () => {
            try {
                const res = await api.put<
                    AxiosResponse<{ idpId: number; redirectUrl: string }>
                >(orgId ? `/org/${orgId}/idp/oidc` : "/idp/oidc", {
                    name: values.name,
                    variant: values.type
                });
                toast({
                    title: t("success"),
                    description: t("idpCreatedDescription")
                });
                const idpId = res.data.data.idpId;
                router.push(
                    orgId
                        ? `/${orgId}/settings/idp/${idpId}/oauth`
                        : `/admin/idp/${idpId}/oauth`
                );
            } catch (e) {
                toast({
                    title: t("error"),
                    description: formatAxiosError(e),
                    variant: "destructive"
                });
            }
        });
    }

    return (
        <Credenza
            open={open}
            onOpenChange={(value) => {
                setOpen(value);
                if (!value) form.reset();
            }}
        >
            <CredenzaContent className="md:top-[clamp(1rem,5vh,64px)] md:max-h-[calc(100dvh-clamp(1rem,5vh,64px)-1rem)]">
                <CredenzaHeader>
                    <CredenzaTitle>{t("idpCreate")}</CredenzaTitle>
                    <CredenzaDescription>
                        {t("idpCreateCredenzaDescription")}
                    </CredenzaDescription>
                </CredenzaHeader>
                <CredenzaBody>
                    <Form {...form}>
                        <form
                            id={FORM_ID}
                            className="space-y-4"
                            onSubmit={form.handleSubmit(onSubmit)}
                        >
                            <FormField
                                control={form.control}
                                name="name"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>{t("name")}</FormLabel>
                                        <FormControl>
                                            <Input autoFocus {...field} />
                                        </FormControl>
                                        <FormDescription>
                                            {t("idpDisplayName")}
                                        </FormDescription>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />
                            <OidcIdpProviderTypeSelect
                                value={type}
                                onTypeChange={onTypeChange}
                            />
                        </form>
                    </Form>
                </CredenzaBody>
                <CredenzaFooter>
                    <CredenzaClose asChild>
                        <Button variant="outline" disabled={loading}>
                            {t("cancel")}
                        </Button>
                    </CredenzaClose>
                    <Button
                        type="submit"
                        form={FORM_ID}
                        loading={loading}
                        disabled={loading}
                    >
                        {t("idpCreateSubmit")}
                    </Button>
                </CredenzaFooter>
            </CredenzaContent>
        </Credenza>
    );
}
