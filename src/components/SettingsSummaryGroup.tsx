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
import {
    InfoSection,
    InfoSectionContent,
    InfoSectionTitle,
    InfoSections
} from "@app/components/InfoSection";
import {
    SettingsSubsectionDescription,
    SettingsSubsectionHeader,
    SettingsSubsectionTitle
} from "@app/components/Settings";
import { Button } from "@app/components/ui/button";
import { cn } from "@app/lib/cn";
import { ExternalLink } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

export type SettingsSummaryRow = { label: string; value: ReactNode };

/**
 * A group of related settings shown read-only under a subsection header,
 * with an Edit button that opens the group's editor (usually a Credenza).
 */
export function SettingsSummaryGroup({
    title,
    description,
    rows,
    disabled,
    onEdit
}: {
    title: string;
    description: string;
    rows: SettingsSummaryRow[];
    disabled: boolean;
    onEdit: () => void;
}) {
    const t = useTranslations();
    return (
        <div className={cn("flex flex-col gap-2", disabled && "opacity-60")}>
            <SettingsSubsectionHeader>
                <SettingsSubsectionTitle>{title}</SettingsSubsectionTitle>
                <SettingsSubsectionDescription>
                    {description}
                </SettingsSubsectionDescription>
            </SettingsSubsectionHeader>
            <InfoSections cols={3} size="sm">
                {rows.map((row) => (
                    <InfoSection key={row.label}>
                        <InfoSectionTitle>{row.label}</InfoSectionTitle>
                        <InfoSectionContent>{row.value}</InfoSectionContent>
                    </InfoSection>
                ))}
            </InfoSections>
            <div className="pt-2">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={onEdit}
                >
                    {t("edit")}
                </Button>
            </div>
        </div>
    );
}

/**
 * The Credenza that edits one SettingsSummaryGroup. Put a form with id
 * `formId` inside; its submit button is the footer's Done button.
 */
export function SettingsGroupCredenza({
    formId,
    title,
    description,
    docsUrl,
    onClose,
    children
}: {
    formId: string;
    title: string;
    description: string;
    docsUrl?: string;
    onClose: () => void;
    children: ReactNode;
}) {
    const t = useTranslations();
    return (
        <Credenza open onOpenChange={(open) => !open && onClose()}>
            <CredenzaContent>
                <CredenzaHeader>
                    <CredenzaTitle>{title}</CredenzaTitle>
                    <CredenzaDescription>
                        {description}
                        {docsUrl && (
                            <>
                                {" "}
                                <a
                                    href={docsUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-primary hover:underline inline-flex items-center gap-1"
                                >
                                    {t("learnMore")}
                                    <ExternalLink className="size-3.5 shrink-0" />
                                </a>
                            </>
                        )}
                    </CredenzaDescription>
                </CredenzaHeader>
                <CredenzaBody>{children}</CredenzaBody>
                <CredenzaFooter>
                    <CredenzaClose asChild>
                        <Button type="button" variant="outline">
                            {t("cancel")}
                        </Button>
                    </CredenzaClose>
                    <Button type="submit" form={formId}>
                        {t("done")}
                    </Button>
                </CredenzaFooter>
            </CredenzaContent>
        </Credenza>
    );
}
