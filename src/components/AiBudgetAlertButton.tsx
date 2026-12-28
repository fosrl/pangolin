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
import { TagInput, type Tag } from "@app/components/tags/tag-input";
import { Button } from "@app/components/ui/button";
import { Input } from "@app/components/ui/input";
import { Label } from "@app/components/ui/label";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { orgQueries } from "@app/lib/queries";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BellPlus, BellRing } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState } from "react";
import { RolesSelector } from "./roles-selector";
import { UsersSelector } from "./users-selector";

const EVENT_TYPE = "ai_budget_exceeded";

/**
 * Prompts the user to add an alert for exceeded AI budgets, or links to the
 * existing ones. AI budget alerts cover every budget in the org, so this is
 * the same on every budget page.
 */
export function AiBudgetAlertButton({ orgId }: { orgId: string }) {
    const t = useTranslations();
    const envContext = useEnvContext();
    const api = createApiClient(envContext);
    const queryClient = useQueryClient();
    const { isPaidUser } = usePaidStatus();
    const isPaid = isPaidUser(tierMatrix.alertingRules);

    const [open, setOpen] = useState(false);
    const [name, setName] = useState(t("aiBudgetAlertDefaultName"));
    const [userTags, setUserTags] = useState<Tag[]>([]);
    const [roleTags, setRoleTags] = useState<Tag[]>([]);
    const [emailTags, setEmailTags] = useState<Tag[]>([]);
    const [activeEmailTagIndex, setActiveEmailTagIndex] = useState<
        number | null
    >(null);
    const [loading, setLoading] = useState(false);

    const rulesQuery = orgQueries.alertRulesForSource({
        orgId,
        eventType: EVENT_TYPE
    });
    const { data: alertRules, isLoading: alertRulesLoading } = useQuery({
        ...rulesQuery,
        enabled: isPaid
    });

    if (envContext.env.flags.disableEnterpriseFeatures) {
        return null;
    }

    async function handleSubmit() {
        if (
            userTags.length === 0 &&
            roleTags.length === 0 &&
            emailTags.length === 0
        ) {
            toast({
                variant: "destructive",
                title: t("uptimeAlertNoRecipients"),
                description: t("uptimeAlertNoRecipientsDescription")
            });
            return;
        }

        setLoading(true);
        try {
            await api.put(`/org/${orgId}/alert-rule`, {
                name,
                eventType: EVENT_TYPE,
                enabled: true,
                cooldownSeconds: 0,
                userIds: userTags.map((tag) => tag.id),
                roleIds: roleTags.map((tag) => Number(tag.id)),
                emails: emailTags.map((tag) => tag.text),
                webhookActions: []
            });

            toast({
                title: t("aiBudgetAlertCreated"),
                description: t("aiBudgetAlertCreatedDescription")
            });

            setOpen(false);
            setName(t("aiBudgetAlertDefaultName"));
            setUserTags([]);
            setRoleTags([]);
            setEmailTags([]);

            queryClient.invalidateQueries({ queryKey: rulesQuery.queryKey });
        } catch (e) {
            toast({
                variant: "destructive",
                title: t("uptimeAlertCreateFailed"),
                description: formatAxiosError(e, t("errorOccurred"))
            });
        }
        setLoading(false);
    }

    const button = alertRulesLoading ? (
        <Button variant="outline" type="button" loading aria-busy="true">
            <BellPlus className="size-4 mr-2" />
            {t("aiBudgetAddAlert")}
        </Button>
    ) : (alertRules?.length ?? 0) > 0 ? (
        <Button variant="outline" asChild>
            <Link href={`/${orgId}/settings/alerting/rules`}>
                <BellRing className="size-4 mr-2" />
                {t("uptimeViewAlerts")}
            </Link>
        </Button>
    ) : (
        <Button variant="outline" onClick={() => setOpen(true)}>
            <BellPlus className="size-4 mr-2" />
            {t("aiBudgetAddAlert")}
        </Button>
    );

    return (
        <>
            {button}
            <Credenza open={open} onOpenChange={setOpen}>
                <CredenzaContent>
                    <CredenzaHeader>
                        <CredenzaTitle>{t("aiBudgetAlertTitle")}</CredenzaTitle>
                        <CredenzaDescription>
                            {t("aiBudgetAlertDescription")}
                        </CredenzaDescription>
                    </CredenzaHeader>
                    <CredenzaBody>
                        <div className="space-y-4">
                            <PaidFeaturesAlert
                                tiers={tierMatrix.alertingRules}
                            />
                            <fieldset
                                disabled={!isPaid}
                                className={
                                    !isPaid
                                        ? "opacity-50 pointer-events-none"
                                        : ""
                                }
                            >
                                <div className="space-y-4">
                                    <div className="space-y-2">
                                        <Label htmlFor="ai-budget-alert-name">
                                            {t("name")}
                                        </Label>
                                        <Input
                                            id="ai-budget-alert-name"
                                            value={name}
                                            onChange={(e) =>
                                                setName(e.target.value)
                                            }
                                            placeholder={t(
                                                "uptimeAlertNamePlaceholder"
                                            )}
                                        />
                                    </div>
                                    <div className="space-y-2">
                                        <Label>
                                            {t("alertingNotifyUsers")}
                                        </Label>
                                        <UsersSelector
                                            selectedUsers={userTags}
                                            orgId={orgId}
                                            onSelectUsers={setUserTags}
                                        />
                                    </div>
                                    <div className="space-y-2">
                                        <Label>
                                            {t("alertingNotifyRoles")}
                                        </Label>
                                        <RolesSelector
                                            selectedRoles={roleTags}
                                            restrictAdminRole
                                            orgId={orgId}
                                            onSelectRoles={setRoleTags}
                                        />
                                    </div>
                                    <div className="space-y-2">
                                        <Label>
                                            {t("uptimeAdditionalEmails")}
                                        </Label>
                                        <TagInput
                                            activeTagIndex={activeEmailTagIndex}
                                            setActiveTagIndex={
                                                setActiveEmailTagIndex
                                            }
                                            placeholder={t(
                                                "alertingEmailPlaceholder"
                                            )}
                                            size="sm"
                                            tags={emailTags}
                                            setTags={(newTags) => {
                                                const next =
                                                    typeof newTags ===
                                                    "function"
                                                        ? newTags(emailTags)
                                                        : newTags;
                                                setEmailTags(next as Tag[]);
                                            }}
                                            allowDuplicates={false}
                                            sortTags
                                            validateTag={(tag) =>
                                                /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
                                                    tag
                                                )
                                            }
                                            delimiterList={[",", "Enter"]}
                                        />
                                    </div>
                                </div>
                            </fieldset>
                        </div>
                    </CredenzaBody>
                    <CredenzaFooter>
                        <CredenzaClose asChild>
                            <Button variant="outline">{t("cancel")}</Button>
                        </CredenzaClose>
                        <Button
                            onClick={handleSubmit}
                            loading={loading}
                            disabled={loading || !isPaid}
                        >
                            {t("uptimeCreateAlert")}
                        </Button>
                    </CredenzaFooter>
                </CredenzaContent>
            </Credenza>
        </>
    );
}
