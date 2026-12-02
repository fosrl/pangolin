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
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import { StrategySelect } from "@app/components/StrategySelect";
import { Button } from "@app/components/ui/button";
import {
    Form,
    FormControl,
    FormField,
    FormItem,
    FormLabel,
    FormMessage
} from "@app/components/ui/form";
import { Input } from "@app/components/ui/input";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { zodResolver } from "@hookform/resolvers/zod";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import type {
    AiAppListMode,
    CreateAiAppListResponse
} from "@server/routers/aiGovernance/types";
import type { AxiosResponse } from "axios";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useMemo, useTransition } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

const FORM_ID = "create-ai-app-list-form";

type CreateAiAppListCredenzaProps = {
    orgId: string;
    open: boolean;
    setOpen: (open: boolean) => void;
};

// Creates a list from a name and a type, then opens the new list's pages to
// pick the apps and configure the rest. The type can't be changed afterwards.
export default function CreateAiAppListCredenza({
    orgId,
    open,
    setOpen
}: CreateAiAppListCredenzaProps) {
    const t = useTranslations();
    const router = useRouter();
    const { env } = useEnvContext();
    const api = createApiClient({ env });
    const { isPaidUser } = usePaidStatus();
    const [loading, startTransition] = useTransition();

    const regulateAvailable = !env.flags.disableEnterpriseFeatures;
    const regulateAllowed = isPaidUser(tierMatrix.aiGovernance);

    const schema = useMemo(
        () =>
            z.object({
                name: z
                    .string()
                    .trim()
                    .min(1, { message: t("nameRequired") })
                    .max(255),
                mode: z.enum(["block", "regulate"])
            }),
        [t]
    );

    const form = useForm<z.infer<typeof schema>>({
        resolver: zodResolver(schema),
        defaultValues: {
            name: "",
            mode: regulateAvailable && regulateAllowed ? "regulate" : "block"
        }
    });

    const mode = form.watch("mode");
    // An unpaid org can look at the regulate type but can't create one.
    const blocked = mode === "regulate" && !regulateAllowed;

    const modeOptions = [
        ...(regulateAvailable
            ? [
                  {
                      id: "regulate" as const,
                      title: t("aiAppListModeRegulate"),
                      description: t("aiAppListModeRegulateDescription")
                  }
              ]
            : []),
        {
            id: "block" as const,
            title: t("aiAppListModeBlock"),
            description: t("aiAppListModeBlockDescription")
        }
    ];

    function onSubmit(values: z.infer<typeof schema>) {
        startTransition(async () => {
            try {
                const res = await api.put<
                    AxiosResponse<CreateAiAppListResponse>
                >(`/org/${orgId}/ai-app-list`, {
                    name: values.name,
                    mode: values.mode,
                    apps: []
                });
                toast({
                    title: t("success"),
                    description: t("aiAppListCreated")
                });
                router.push(
                    `/${orgId}/settings/ai-app-lists/${res.data.data.aiAppListId}/apps`
                );
            } catch (e) {
                toast({
                    variant: "destructive",
                    title: t("aiAppListErrorSave"),
                    description: formatAxiosError(e)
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
            <CredenzaContent>
                <CredenzaHeader>
                    <CredenzaTitle>{t("aiAppListCreateTitle")}</CredenzaTitle>
                    <CredenzaDescription>
                        {t("aiAppListCreateDescription")}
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
                                            <Input
                                                autoComplete="off"
                                                {...field}
                                            />
                                        </FormControl>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />
                            <FormField
                                control={form.control}
                                name="mode"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>{t("type")}</FormLabel>
                                        <StrategySelect<AiAppListMode>
                                            idPrefix="create-ai-app-list-mode"
                                            value={field.value}
                                            options={modeOptions}
                                            onChange={field.onChange}
                                            cols={1}
                                        />
                                    </FormItem>
                                )}
                            />
                            {mode === "regulate" && (
                                <PaidFeaturesAlert
                                    tiers={tierMatrix.aiGovernance}
                                />
                            )}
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
                        disabled={loading || blocked}
                    >
                        {t("aiAppListCreate")}
                    </Button>
                </CredenzaFooter>
            </CredenzaContent>
        </Credenza>
    );
}
