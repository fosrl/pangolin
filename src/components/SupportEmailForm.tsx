"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { CheckCircle2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useUserContext } from "@app/hooks/useUserContext";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { useToast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { Button } from "@app/components/ui/button";
import { Input } from "@app/components/ui/input";
import { Textarea } from "@app/components/ui/textarea";
import {
    Form,
    FormControl,
    FormField,
    FormItem,
    FormLabel,
    FormMessage
} from "@app/components/ui/form";

type SupportFormValues = {
    subject: string;
    body: string;
};

type SupportEmailFormProps = {
    /** shown under the title, e.g. to say support replies by email */
    description?: string;
    /** label of the secondary button; defaults to "Cancel" */
    cancelLabel?: string;
    onCancel: () => void;
};

/**
 * The "message support" email form for Pangolin Cloud (`/send-support-request`).
 * Shows a sent confirmation after a successful send.
 */
export function SupportEmailForm({
    description,
    cancelLabel,
    onCancel
}: SupportEmailFormProps) {
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isSuccess, setIsSuccess] = useState(false);
    const { user } = useUserContext();
    const { env } = useEnvContext();
    const api = createApiClient({ env });
    const { toast } = useToast();
    const t = useTranslations();

    const form = useForm<SupportFormValues>({
        resolver: zodResolver(
            z.object({
                subject: z
                    .string()
                    .min(1, t("supportSubjectRequired"))
                    .max(255, t("supportSubjectMaxLength")),
                body: z.string().min(1, t("supportMessageRequired"))
            })
        ),
        defaultValues: {
            subject: "",
            body: ""
        }
    });

    if (!user?.email) {
        return (
            <p className="text-sm text-muted-foreground">
                {t("supportNotAvailableDescription")}
            </p>
        );
    }

    const onSubmit = async (data: SupportFormValues) => {
        setIsSubmitting(true);
        try {
            await api.post("/send-support-request", {
                subject: data.subject,
                body: data.body
            });

            setIsSuccess(true);

            toast({
                title: t("supportRequestSentTitle"),
                description: t("supportRequestSentDescription")
            });

            form.reset();
        } catch (error) {
            toast({
                variant: "destructive",
                title: t("supportRequestFailedTitle"),
                description: formatAxiosError(
                    error,
                    t("supportRequestFailedDescription")
                )
            });
        } finally {
            setIsSubmitting(false);
        }
    };

    if (isSuccess) {
        return (
            <div className="flex flex-col items-center justify-center py-8 space-y-4">
                <CheckCircle2 className="h-16 w-16 text-green-500" />
                <h3 className="text-lg font-semibold">
                    {t("supportMessageSent")}
                </h3>
                <p className="text-sm text-muted-foreground text-center">
                    {t("supportWillContact")}
                </p>
            </div>
        );
    }

    return (
        <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
                <div className="space-y-1">
                    <h3 className="text-base font-semibold">
                        {t("supportCloudAccountTitle")}
                    </h3>
                    {description && (
                        <p className="text-sm text-muted-foreground">
                            {description}
                        </p>
                    )}
                </div>

                <FormItem>
                    <FormLabel>{t("supportReplyTo")}</FormLabel>
                    <FormControl>
                        <Input value={user.email} disabled />
                    </FormControl>
                </FormItem>

                <FormField
                    control={form.control}
                    name="subject"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t("supportSubject")}</FormLabel>
                            <FormControl>
                                <Input
                                    placeholder={t("supportSubjectPlaceholder")}
                                    disabled={isSubmitting}
                                    {...field}
                                />
                            </FormControl>
                            <FormMessage />
                        </FormItem>
                    )}
                />

                <FormField
                    control={form.control}
                    name="body"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t("supportMessage")}</FormLabel>
                            <FormControl>
                                <Textarea
                                    placeholder={t("supportMessagePlaceholder")}
                                    rows={5}
                                    disabled={isSubmitting}
                                    {...field}
                                />
                            </FormControl>
                            <FormMessage />
                        </FormItem>
                    )}
                />

                <div className="flex justify-end gap-2">
                    <Button
                        type="button"
                        variant="outline"
                        onClick={onCancel}
                        disabled={isSubmitting}
                    >
                        {cancelLabel ?? t("cancel")}
                    </Button>
                    <Button
                        type="submit"
                        disabled={isSubmitting}
                        loading={isSubmitting}
                    >
                        {t("supportSend")}
                    </Button>
                </div>
            </form>
        </Form>
    );
}
