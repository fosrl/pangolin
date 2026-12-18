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
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue
} from "@app/components/ui/select";
import { Textarea } from "@app/components/ui/textarea";
import {
    AI_GUARDRAIL_ACTIONS,
    AI_REDACTION_STRATEGIES,
    AI_REGEX_FLAGS,
    aiRegexPatternError,
    type AiGuardrailAction,
    type AiRedactionStrategy
} from "@app/lib/aiAppCatalog";
import { zodResolver } from "@hookform/resolvers/zod";
import { useTranslations } from "next-intl";
import { useEffect, useMemo } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

// "none" stands in for the empty flags value, which a Select can't hold.
const NO_FLAGS = "none";

/**
 * What the modal edits. "secrets" has only an action; "pii" adds the pattern
 * (with its default to reset to) and allowed values; "custom" is a full
 * regex rule.
 */
export type AiGuardrailCredenzaKind = "secrets" | "pii" | "custom";

export type AiGuardrailValues = {
    name: string;
    action: AiGuardrailAction;
    pattern: string;
    flags: string;
    redactionStrategy: AiRedactionStrategy;
    entityType: string;
    allowedValues: string[];
};

type AiGuardrailCredenzaProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    kind: AiGuardrailCredenzaKind;
    title: string;
    description: string;
    values: AiGuardrailValues;
    /** For "pii": the built-in pattern the reset button restores. */
    defaultPattern?: string;
    onSave: (values: AiGuardrailValues) => void;
};

const FORM_ID = "ai-guardrail-form";

export function AiGuardrailCredenza({
    open,
    onOpenChange,
    kind,
    title,
    description,
    values,
    defaultPattern,
    onSave
}: AiGuardrailCredenzaProps) {
    const t = useTranslations();
    const hasPattern = kind !== "secrets";
    const custom = kind === "custom";

    const schema = useMemo(
        () =>
            z
                .object({
                    name: z.string().trim().max(255),
                    action: z.enum(AI_GUARDRAIL_ACTIONS),
                    pattern: z.string(),
                    flags: z.string(),
                    redactionStrategy: z.enum(AI_REDACTION_STRATEGIES),
                    entityType: z
                        .string()
                        .trim()
                        .max(64)
                        .regex(/^[A-Za-z0-9_]*$/, {
                            message: t("aiRegexEntityTypeInvalid")
                        }),
                    allowedValues: z.string()
                })
                .superRefine((v, ctx) => {
                    if (custom && v.name === "") {
                        ctx.addIssue({
                            code: "custom",
                            path: ["name"],
                            message: t("nameRequired")
                        });
                    }
                    if (hasPattern && aiRegexPatternError(v.pattern)) {
                        ctx.addIssue({
                            code: "custom",
                            path: ["pattern"],
                            message: t("aiRegexPatternInvalid")
                        });
                    }
                }),
        [t, custom, hasPattern]
    );

    const toForm = (v: AiGuardrailValues) => ({
        ...v,
        flags: v.flags || NO_FLAGS,
        allowedValues: v.allowedValues.join("\n")
    });

    const form = useForm<z.infer<typeof schema>>({
        resolver: zodResolver(schema),
        defaultValues: toForm(values)
    });

    useEffect(() => {
        if (open) form.reset(toForm(values));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, values]);

    function onSubmit(v: z.infer<typeof schema>) {
        onSave({
            name: v.name,
            action: v.action,
            pattern: v.pattern,
            flags: v.flags === NO_FLAGS ? "" : v.flags,
            redactionStrategy: v.redactionStrategy,
            entityType: v.entityType,
            allowedValues: v.allowedValues
                .split("\n")
                .map((s) => s.trim())
                .filter(Boolean)
        });
        onOpenChange(false);
    }

    const actionLabel = (action: string) =>
        action === "block"
            ? t("aiGuardrailActionBlock")
            : action === "redact"
              ? t("aiGuardrailActionRedact")
              : t("aiGuardrailActionDetect");

    const strategyLabel = (strategy: string) =>
        strategy === "mask"
            ? t("aiRedactionStrategyMask")
            : strategy === "hash"
              ? t("aiRedactionStrategyHash")
              : t("aiRedactionStrategyReplace");

    const action = form.watch("action");
    const pattern = form.watch("pattern");

    return (
        <Credenza open={open} onOpenChange={onOpenChange}>
            <CredenzaContent>
                <CredenzaHeader>
                    <CredenzaTitle>{title}</CredenzaTitle>
                    <CredenzaDescription>{description}</CredenzaDescription>
                </CredenzaHeader>
                <CredenzaBody>
                    <Form {...form}>
                        <form
                            id={FORM_ID}
                            onSubmit={(e) => {
                                // The modal sits inside the list's form.
                                e.stopPropagation();
                                form.handleSubmit(onSubmit)(e);
                            }}
                            className="space-y-4"
                        >
                            {custom && (
                                <FormField
                                    control={form.control}
                                    name="name"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>{t("name")}</FormLabel>
                                            <FormControl>
                                                <Input {...field} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                            )}

                            <FormField
                                control={form.control}
                                name="action"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>
                                            {t("aiGuardrailAction")}
                                        </FormLabel>
                                        <Select
                                            value={field.value}
                                            onValueChange={field.onChange}
                                        >
                                            <FormControl>
                                                <SelectTrigger className="w-full">
                                                    <SelectValue />
                                                </SelectTrigger>
                                            </FormControl>
                                            <SelectContent>
                                                {AI_GUARDRAIL_ACTIONS.map(
                                                    (a) => (
                                                        <SelectItem
                                                            key={a}
                                                            value={a}
                                                        >
                                                            {actionLabel(a)}
                                                        </SelectItem>
                                                    )
                                                )}
                                            </SelectContent>
                                        </Select>
                                        <FormDescription>
                                            {t("aiGuardrailActionDescription")}
                                        </FormDescription>
                                    </FormItem>
                                )}
                            />

                            {hasPattern && (
                                <FormField
                                    control={form.control}
                                    name="pattern"
                                    render={({ field }) => (
                                        <FormItem>
                                            <div className="flex items-center justify-between gap-2">
                                                <FormLabel>
                                                    {t("aiRegexPattern")}
                                                </FormLabel>
                                                {defaultPattern !== undefined &&
                                                    pattern !==
                                                        defaultPattern && (
                                                        <Button
                                                            type="button"
                                                            variant="text"
                                                            size="sm"
                                                            className="h-auto px-0"
                                                            onClick={() =>
                                                                form.setValue(
                                                                    "pattern",
                                                                    defaultPattern,
                                                                    {
                                                                        shouldValidate: true
                                                                    }
                                                                )
                                                            }
                                                        >
                                                            {t(
                                                                "aiPiiResetPattern"
                                                            )}
                                                        </Button>
                                                    )}
                                            </div>
                                            <FormControl>
                                                <Textarea
                                                    {...field}
                                                    className="font-mono text-xs"
                                                    rows={3}
                                                />
                                            </FormControl>
                                            <FormDescription>
                                                {t("aiRegexRulesDescription")}
                                            </FormDescription>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                            )}

                            {custom && (
                                <div className="grid gap-4 sm:grid-cols-2">
                                    <FormField
                                        control={form.control}
                                        name="flags"
                                        render={({ field }) => (
                                            <FormItem>
                                                <FormLabel>
                                                    {t("aiRegexFlags")}
                                                </FormLabel>
                                                <Select
                                                    value={field.value}
                                                    onValueChange={
                                                        field.onChange
                                                    }
                                                >
                                                    <FormControl>
                                                        <SelectTrigger className="w-full">
                                                            <SelectValue />
                                                        </SelectTrigger>
                                                    </FormControl>
                                                    <SelectContent>
                                                        {AI_REGEX_FLAGS.map(
                                                            (f) => (
                                                                <SelectItem
                                                                    key={
                                                                        f ||
                                                                        NO_FLAGS
                                                                    }
                                                                    value={
                                                                        f ||
                                                                        NO_FLAGS
                                                                    }
                                                                >
                                                                    {f ||
                                                                        t(
                                                                            "none"
                                                                        )}
                                                                </SelectItem>
                                                            )
                                                        )}
                                                    </SelectContent>
                                                </Select>
                                            </FormItem>
                                        )}
                                    />
                                    <FormField
                                        control={form.control}
                                        name="entityType"
                                        render={({ field }) => (
                                            <FormItem>
                                                <FormLabel>
                                                    {t("aiRegexEntityType")}
                                                </FormLabel>
                                                <FormControl>
                                                    <Input
                                                        {...field}
                                                        placeholder="SECRET"
                                                    />
                                                </FormControl>
                                                <FormMessage />
                                            </FormItem>
                                        )}
                                    />
                                    {action === "redact" && (
                                        <FormField
                                            control={form.control}
                                            name="redactionStrategy"
                                            render={({ field }) => (
                                                <FormItem>
                                                    <FormLabel>
                                                        {t(
                                                            "aiRedactionStrategy"
                                                        )}
                                                    </FormLabel>
                                                    <Select
                                                        value={field.value}
                                                        onValueChange={
                                                            field.onChange
                                                        }
                                                    >
                                                        <FormControl>
                                                            <SelectTrigger className="w-full">
                                                                <SelectValue />
                                                            </SelectTrigger>
                                                        </FormControl>
                                                        <SelectContent>
                                                            {AI_REDACTION_STRATEGIES.map(
                                                                (s) => (
                                                                    <SelectItem
                                                                        key={s}
                                                                        value={
                                                                            s
                                                                        }
                                                                    >
                                                                        {strategyLabel(
                                                                            s
                                                                        )}
                                                                    </SelectItem>
                                                                )
                                                            )}
                                                        </SelectContent>
                                                    </Select>
                                                </FormItem>
                                            )}
                                        />
                                    )}
                                </div>
                            )}

                            {hasPattern && (
                                <FormField
                                    control={form.control}
                                    name="allowedValues"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>
                                                {t("aiRegexAllowedValues")}
                                            </FormLabel>
                                            <FormControl>
                                                <Textarea {...field} rows={3} />
                                            </FormControl>
                                            <FormDescription>
                                                {t(
                                                    "aiRegexAllowedValuesDescription"
                                                )}
                                            </FormDescription>
                                        </FormItem>
                                    )}
                                />
                            )}
                        </form>
                    </Form>
                </CredenzaBody>
                <CredenzaFooter>
                    <CredenzaClose asChild>
                        <Button variant="outline">{t("close")}</Button>
                    </CredenzaClose>
                    <Button type="submit" form={FORM_ID}>
                        {t("save")}
                    </Button>
                </CredenzaFooter>
            </CredenzaContent>
        </Credenza>
    );
}
