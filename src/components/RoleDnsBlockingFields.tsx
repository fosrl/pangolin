"use client";

import LearnMoreLink from "@app/components/LearnMoreLink";

import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import {
    SettingsSubsectionDescription,
    SettingsSubsectionHeader,
    SettingsSubsectionTitle
} from "@app/components/Settings";
import { SwitchInput } from "@app/components/SwitchInput";
import { Button } from "@app/components/ui/button";
import { Checkbox } from "@app/components/ui/checkbox";
import {
    Command,
    CommandEmpty,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList
} from "@app/components/ui/command";
import {
    Popover,
    PopoverContent,
    PopoverTrigger
} from "@app/components/ui/popover";
import { Switch } from "@app/components/ui/switch";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { createApiClient } from "@app/lib/api";
import { cn } from "@app/lib/cn";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import type {
    DnsBlockCategoryInfo,
    DnsBlockListSummary,
    DnsListType,
    ListDnsBlockCategoriesResponse,
    ListDnsBlockListsResponse,
    RoleDnsBlockingValues
} from "@server/routers/dnsBlocking/types";
import { useQuery } from "@tanstack/react-query";
import type { AxiosResponse } from "axios";
import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";

export const defaultRoleDnsBlocking: RoleDnsBlockingValues = {
    enabled: false,
    categories: [],
    listIds: []
};

export async function saveRoleDnsBlocking(
    api: ReturnType<typeof createApiClient>,
    roleId: number,
    values: RoleDnsBlockingValues
) {
    await api.post(`/role/${roleId}/dns-blocking`, values);
}

/** Section description with a link out to the org's DNS lists. */
export function RoleDnsBlockingDescription() {
    const t = useTranslations();
    const { env } = useEnvContext();
    if (env.flags.disableEnterpriseFeatures) {
        return <>{t("accessRoleDnsBlockingDescription")}</>;
    }
    return (
        <>
            {t("accessRoleDnsBlockingDescription")}{" "}
            <LearnMoreLink href="/manage/internet-security/dns-filtering/enable-on-roles" />
        </>
    );
}

type RoleDnsBlockingFieldsProps = {
    orgId: string;
    value: RoleDnsBlockingValues;
    onChange: (value: RoleDnsBlockingValues) => void;
    disabled?: boolean;
};

export function RoleDnsBlockingFields({
    orgId,
    value,
    onChange,
    disabled = false
}: RoleDnsBlockingFieldsProps) {
    const t = useTranslations();
    const { env } = useEnvContext();
    const api = createApiClient({ env });
    const hidePaid = env.flags.disableEnterpriseFeatures;

    // Ads and malware blocking is open to everyone; the other categories and
    // custom lists need a license, and the server says which the org has.
    const categoriesQuery = useQuery({
        queryKey: ["ORG", orgId, "DNS_BLOCK_CATEGORIES"] as const,
        queryFn: async ({ signal }) => {
            const res = await api.get<
                AxiosResponse<ListDnsBlockCategoriesResponse>
            >(`/org/${orgId}/dns-block-categories`, { signal });
            return res.data.data;
        }
    });
    const customListsAvailable =
        categoriesQuery.data?.customListsAvailable ?? false;

    const listsQuery = useQuery({
        queryKey: ["ORG", orgId, "DNS_BLOCK_LISTS"] as const,
        queryFn: async ({ signal }) => {
            const res = await api.get<AxiosResponse<ListDnsBlockListsResponse>>(
                `/org/${orgId}/dns-block-lists`,
                { signal }
            );
            return res.data.data.lists;
        },
        enabled: customListsAvailable
    });

    const fieldsDisabled = disabled || !value.enabled;
    const lists = customListsAvailable ? (listsQuery.data ?? []) : [];
    const categories = categoriesQuery.data?.categories ?? [];
    const availableCategories = categories.filter((c) => c.available);
    const lockedCategories = hidePaid
        ? []
        : categories.filter((c) => !c.available);
    const showCustomLists = !hidePaid || customListsAvailable;
    const showPaidAlert =
        !hidePaid &&
        categoriesQuery.data !== undefined &&
        (!customListsAvailable || lockedCategories.length > 0);
    // Everything below the paid banner is grayed out without a license.
    const customDisabled = fieldsDisabled || !customListsAvailable;

    function setCategory(id: string, checked: boolean) {
        const without = value.categories.filter((c) => c !== id);
        onChange({
            ...value,
            categories: checked ? [...without, id] : without
        });
    }

    function addLists(listIds: number[]) {
        const next = new Set(value.listIds);
        for (const id of listIds) next.add(id);
        onChange({ ...value, listIds: [...next] });
    }

    function removeList(listId: number) {
        onChange({
            ...value,
            listIds: value.listIds.filter((id) => id !== listId)
        });
    }

    const selectedLists = (type: DnsListType) =>
        lists.filter(
            (l) =>
                l.listType === type && value.listIds.includes(l.dnsBlockListId)
        );
    const unselectedLists = (type: DnsListType) =>
        lists
            .filter(
                (l) =>
                    l.listType === type &&
                    !value.listIds.includes(l.dnsBlockListId)
            )
            .map((l) => ({
                id: l.dnsBlockListId,
                name: l.name,
                meta: t("dnsBlockListDomainCount", { count: l.domainCount })
            }));

    function renderCategory(category: DnsBlockCategoryInfo) {
        const label = categoryLabel(category.id, t);
        return (
            <DnsListCard
                key={category.id}
                name={label.name}
                description={label.description}
                meta={t("dnsBlockListDomainCount", {
                    count: category.domainCount
                })}
                disabled={fieldsDisabled || !category.available}
                action={
                    <Switch
                        aria-label={label.name}
                        checked={value.categories.includes(category.id)}
                        disabled={fieldsDisabled || !category.available}
                        onCheckedChange={(checked) =>
                            setCategory(category.id, checked)
                        }
                    />
                }
            />
        );
    }

    function renderCustomList(list: DnsBlockListSummary) {
        return (
            <DnsListCard
                key={list.dnsBlockListId}
                name={list.name}
                description={list.description}
                meta={t("dnsBlockListDomainCount", {
                    count: list.domainCount
                })}
                disabled={customDisabled}
                action={
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 text-muted-foreground hover:text-foreground"
                        aria-label={t("dnsBlockingRemoveList")}
                        disabled={customDisabled}
                        onClick={() => removeList(list.dnsBlockListId)}
                    >
                        <Trash2 className="size-4" />
                    </Button>
                }
            />
        );
    }

    const allowSelected = selectedLists("allow");

    return (
        <div className="space-y-6">
            <SwitchInput
                id="dns-blocking-enabled"
                label={t("dnsBlockingEnabled")}
                description={t("dnsBlockingEnabledDescription")}
                checked={value.enabled}
                disabled={disabled}
                onCheckedChange={(enabled) => onChange({ ...value, enabled })}
            />

            <div>
                <SettingsSubsectionHeader className="pt-0">
                    <SettingsSubsectionTitle>
                        {t("dnsBlockingBlockLists")}
                    </SettingsSubsectionTitle>
                    <SettingsSubsectionDescription>
                        {t("dnsBlockingBlockListsDescription")}
                    </SettingsSubsectionDescription>
                </SettingsSubsectionHeader>
                <div className="space-y-2 [&>[data-slot=paid-features-alert]]:my-2">
                    {availableCategories.map(renderCategory)}
                    {showPaidAlert && (
                        <PaidFeaturesAlert tiers={tierMatrix.dnsBlocking} />
                    )}
                    {lockedCategories.map(renderCategory)}
                    {selectedLists("block").map(renderCustomList)}
                    {showCustomLists && (
                        <DnsListPicker
                            buttonText={t("dnsBlockingAddBlockList")}
                            emptyText={t("dnsBlockingNoBlockListsToAdd")}
                            lists={unselectedLists("block")}
                            disabled={customDisabled}
                            onAdd={addLists}
                        />
                    )}
                </div>
            </div>

            {showCustomLists && (
                <div>
                    <SettingsSubsectionHeader>
                        <SettingsSubsectionTitle>
                            {t("dnsBlockingAllowLists")}
                        </SettingsSubsectionTitle>
                        <SettingsSubsectionDescription>
                            {t("dnsBlockingAllowListsDescription")}
                        </SettingsSubsectionDescription>
                    </SettingsSubsectionHeader>
                    <div className="space-y-2">
                        {allowSelected.map(renderCustomList)}
                        <DnsListPicker
                            buttonText={t("dnsBlockingAddAllowList")}
                            emptyText={t("dnsBlockingNoAllowListsToAdd")}
                            lists={unselectedLists("allow")}
                            disabled={customDisabled}
                            onAdd={addLists}
                        />
                    </div>
                </div>
            )}
        </div>
    );
}

function categoryLabel(
    id: string,
    t: ReturnType<typeof useTranslations>
): { name: string; description: string } {
    switch (id) {
        case "ads":
            return {
                name: t("dnsBlockCategoryAds"),
                description: t("dnsBlockCategoryAdsDescription")
            };
        case "fakenews":
            return {
                name: t("dnsBlockCategoryFakenews"),
                description: t("dnsBlockCategoryFakenewsDescription")
            };
        case "gambling":
            return {
                name: t("dnsBlockCategoryGambling"),
                description: t("dnsBlockCategoryGamblingDescription")
            };
        case "adult":
            return {
                name: t("dnsBlockCategoryAdult"),
                description: t("dnsBlockCategoryAdultDescription")
            };
        case "social":
            return {
                name: t("dnsBlockCategorySocial"),
                description: t("dnsBlockCategorySocialDescription")
            };
        default:
            return { name: id, description: "" };
    }
}

/** A list or category selected on a role, with its remove/toggle control. */
export function DnsListCard({
    name,
    description,
    meta,
    disabled,
    action
}: {
    name: string;
    description: string | null;
    /** Short detail shown next to the name, such as the domain count. */
    meta?: string;
    disabled: boolean;
    action: React.ReactNode;
}) {
    return (
        <div
            className={cn(
                "flex items-center gap-4 rounded-md border border-input px-4 py-3",
                disabled && "opacity-60"
            )}
        >
            <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
                    <span className="font-medium">{name}</span>
                    {meta && (
                        <span className="text-muted-foreground">{meta}</span>
                    )}
                </div>
                {description && (
                    <p className="text-sm text-muted-foreground">
                        {description}
                    </p>
                )}
            </div>
            <div className="shrink-0">{action}</div>
        </div>
    );
}

export type PickerList = { id: number; name: string; meta?: string };

/** "Add" button with a searchable multi-select of the org's lists. */
export function DnsListPicker({
    buttonText,
    emptyText,
    lists,
    disabled,
    onAdd,
    searchPlaceholder
}: {
    buttonText: string;
    emptyText: string;
    lists: PickerList[];
    disabled: boolean;
    onAdd: (listIds: number[]) => void;
    searchPlaceholder?: string;
}) {
    const t = useTranslations();
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [selected, setSelected] = useState<Set<number>>(new Set());

    const visible = useMemo(() => {
        const q = query.trim().toLowerCase();
        return q
            ? lists.filter((l) => l.name.toLowerCase().includes(q))
            : lists;
    }, [lists, query]);

    function reset() {
        setQuery("");
        setSelected(new Set());
    }

    function toggle(listId: number) {
        setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(listId)) next.delete(listId);
            else next.add(listId);
            return next;
        });
    }

    function addSelected() {
        onAdd([...selected]);
        reset();
        setOpen(false);
    }

    return (
        <Popover
            open={open}
            onOpenChange={(next) => {
                if (disabled) return;
                setOpen(next);
                if (!next) reset();
            }}
        >
            <PopoverTrigger asChild>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-fit"
                    disabled={disabled}
                >
                    <Plus className="size-4" />
                    {buttonText}
                </Button>
            </PopoverTrigger>
            <PopoverContent
                align="start"
                collisionPadding={8}
                className="flex w-[min(100vw-2rem,24rem)] max-h-[min(24rem,var(--radix-popover-content-available-height))] flex-col overflow-hidden p-0"
            >
                <Command
                    shouldFilter={false}
                    className="flex min-h-0 flex-1 flex-col overflow-hidden"
                >
                    <CommandInput
                        placeholder={
                            searchPlaceholder ?? t("dnsBlockListsSearch")
                        }
                        value={query}
                        onValueChange={setQuery}
                    />
                    <CommandList className="max-h-none min-h-0 flex-1 overflow-y-auto overscroll-contain">
                        <CommandEmpty>{emptyText}</CommandEmpty>
                        {visible.length > 0 && (
                            <CommandGroup className="overflow-visible">
                                {visible.map((list) => (
                                    <CommandItem
                                        key={list.id}
                                        value={String(list.id)}
                                        onSelect={() => toggle(list.id)}
                                        className="gap-2"
                                    >
                                        <Checkbox
                                            checked={selected.has(list.id)}
                                            className="pointer-events-none"
                                            tabIndex={-1}
                                            aria-hidden
                                        />
                                        <span className="min-w-0 flex-1 truncate">
                                            {list.name}
                                        </span>
                                        {list.meta && (
                                            <span className="shrink-0 text-xs text-muted-foreground">
                                                {list.meta}
                                            </span>
                                        )}
                                    </CommandItem>
                                ))}
                            </CommandGroup>
                        )}
                    </CommandList>
                    {selected.size > 0 && (
                        <div className="flex shrink-0 items-center justify-between gap-2 border-t p-2">
                            <span className="text-xs text-muted-foreground">
                                {t("dnsBlockingListsSelected", {
                                    count: selected.size
                                })}
                            </span>
                            <Button
                                type="button"
                                size="sm"
                                onClick={addSelected}
                            >
                                {t("dnsBlockingAddSelected")}
                            </Button>
                        </div>
                    )}
                </Command>
            </PopoverContent>
        </Popover>
    );
}
