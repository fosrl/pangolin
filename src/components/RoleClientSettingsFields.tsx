"use client";

import { OptionSelect } from "@app/components/OptionSelect";
import { Alert, AlertDescription, AlertTitle } from "@app/components/ui/alert";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import {
    SettingsGroupCredenza,
    SettingsSummaryGroup
} from "@app/components/SettingsSummaryGroup";
import { SwitchInput } from "@app/components/SwitchInput";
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
    SelectSeparator,
    SelectTrigger,
    SelectValue
} from "@app/components/ui/select";
import { createApiClient } from "@app/lib/api";
import { orgQueries } from "@app/lib/queries";
import { zodResolver } from "@hookform/resolvers/zod";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import {
    matchDomainPattern,
    toMatchDomainRoute,
    type MatchDomainEntry
} from "@server/lib/matchDomains";
import type { RoleClientSettingsValues } from "@server/routers/role/types";
import type { ListAllSiteResourcesByOrgResponse } from "@server/routers/siteResource";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Plus, Trash2, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import {
    useFieldArray,
    useForm,
    useWatch,
    type FieldValues,
    type Path,
    type UseFormReturn
} from "react-hook-form";
import { z } from "zod";

export const defaultRoleClientSettings: RoleClientSettingsValues = {
    enabled: false,
    overrideDns: null,
    mtu: null,
    tunnelDns: null,
    primaryDns: null,
    secondaryDns: null,
    exitNodeTakesPrecedence: null,
    exitNodeSiteResourceId: null,
    exitNodeLocked: false,
    matchDomains: null,
    preferLocalRoutes: null
};

export async function saveRoleClientSettings(
    api: ReturnType<typeof createApiClient>,
    roleId: number,
    settings: RoleClientSettingsValues
) {
    await api.post(`/role/${roleId}/client-settings`, settings);
}

type ManagedBoolean = "unmanaged" | "on" | "off";
type SettingsSectionKey = "dns" | "exitNode" | "advanced";

const NO_EXIT_NODE = "none";

const DNS_UNMANAGED = "unmanaged";
const DNS_CUSTOM = "custom";

// Well-known public resolvers offered in the upstream DNS pickers. Provider
// names are brands, so they aren't translated.
const PUBLIC_DNS_SERVERS: { provider: string; address: string }[] = [
    { provider: "Cloudflare", address: "1.1.1.1" },
    { provider: "Cloudflare", address: "1.0.0.1" },
    { provider: "Google", address: "8.8.8.8" },
    { provider: "Google", address: "8.8.4.4" },
    { provider: "Quad9", address: "9.9.9.9" },
    { provider: "Quad9", address: "149.112.112.112" },
    { provider: "OpenDNS", address: "208.67.222.222" },
    { provider: "OpenDNS", address: "208.67.220.220" }
];

function publicDnsLabel(address: string): string | undefined {
    const server = PUBLIC_DNS_SERVERS.find((s) => s.address === address);
    return server ? `${server.provider} (${server.address})` : undefined;
}

// Splits a stored DNS server into the picker's choice and its custom value.
function toDnsChoice(address: string | null): {
    choice: string;
    custom: string;
} {
    if (!address) return { choice: DNS_UNMANAGED, custom: "" };
    if (publicDnsLabel(address)) return { choice: address, custom: "" };
    return { choice: DNS_CUSTOM, custom: address };
}

function fromDnsChoice(choice: string, custom: string): string | null {
    if (choice === DNS_UNMANAGED) return null;
    if (choice === DNS_CUSTOM) return custom.trim() || null;
    return choice;
}
const CLIENT_SETTINGS_DOCS_URL =
    "https://docs.pangolin.net/manage/clients/platforms#shared-preferences-all-platforms";
const managedBooleanSchema = z.enum(["unmanaged", "on", "off"]);

function toManagedBoolean(value: boolean | null): ManagedBoolean {
    return value === null ? "unmanaged" : value ? "on" : "off";
}

function fromManagedBoolean(value: ManagedBoolean): boolean | null {
    return value === "unmanaged" ? null : value === "on";
}

type RoleClientSettingsFieldsProps = {
    orgId: string;
    /** Gateway resources loaded on the server, so exit node names show at once. */
    initialGateways?: ListAllSiteResourcesByOrgResponse["siteResources"];
    value: RoleClientSettingsValues;
    onChange: (value: RoleClientSettingsValues) => void;
    disabled?: boolean;
};

export function RoleClientSettingsFields({
    orgId,
    initialGateways,
    value,
    onChange,
    disabled = false
}: RoleClientSettingsFieldsProps) {
    const t = useTranslations();
    const [editing, setEditing] = useState<SettingsSectionKey | null>(null);

    const gatewaysQuery = useQuery({
        ...orgQueries.gatewayResources({ orgId }),
        enabled: !disabled,
        initialData: initialGateways
    });
    const gateways = gatewaysQuery.data ?? [];

    const cardsDisabled = disabled || !value.enabled;

    function apply(changes: Partial<RoleClientSettingsValues>) {
        onChange({ ...value, ...changes });
        setEditing(null);
    }

    function booleanLabel(setting: boolean | null) {
        if (setting === null) return t("clientSettingsUnmanaged");
        return setting ? t("clientSettingsOn") : t("clientSettingsOff");
    }

    function dnsLabel(address: string | null) {
        if (!address) return t("clientSettingsUnmanaged");
        return publicDnsLabel(address) ?? address;
    }

    function textLabel(setting: string | number | null) {
        return setting === null || setting === ""
            ? t("clientSettingsUnmanaged")
            : String(setting);
    }

    const exitNodeName =
        value.exitNodeSiteResourceId === null
            ? t("clientSettingsUnmanaged")
            : (gateways.find(
                  (g) => g.siteResourceId === value.exitNodeSiteResourceId
              )?.name ?? String(value.exitNodeSiteResourceId));

    const matchDomains = value.matchDomains ?? [];

    return (
        <div className="space-y-6">
            <PaidFeaturesAlert tiers={tierMatrix.clientSettings} />

            <SwitchInput
                id="client-settings-enabled"
                label={t("clientSettingsEnabled")}
                description={t("clientSettingsEnabledDescription")}
                checked={value.enabled}
                disabled={disabled}
                onCheckedChange={(enabled) => onChange({ ...value, enabled })}
            />

            <div className="flex flex-col gap-6">
                <SettingsSummaryGroup
                    title={t("clientSettingsSectionDns")}
                    description={t("clientSettingsSectionDnsDescription")}
                    disabled={cardsDisabled}
                    onEdit={() => setEditing("dns")}
                    rows={[
                        {
                            label: t("clientSettingsOverrideDns"),
                            value: booleanLabel(value.overrideDns)
                        },
                        {
                            label: t("clientSettingsTunnelDns"),
                            value: booleanLabel(value.tunnelDns)
                        },
                        {
                            label: t("clientSettingsPrimaryDns"),
                            value: dnsLabel(value.primaryDns)
                        },
                        {
                            label: t("clientSettingsSecondaryDns"),
                            value: dnsLabel(value.secondaryDns)
                        },
                        {
                            label: t("clientSettingsMatchDomains"),
                            value:
                                matchDomains.length === 0
                                    ? t("clientSettingsUnmanaged")
                                    : matchDomains.length === 1
                                      ? matchDomainPattern(matchDomains[0])
                                      : t("clientSettingsMatchDomainsCount", {
                                            count: matchDomains.length
                                        })
                        }
                    ]}
                />

                <SettingsSummaryGroup
                    title={t("clientSettingsSectionExitNode")}
                    description={t("clientSettingsSectionExitNodeDescription")}
                    disabled={cardsDisabled}
                    onEdit={() => setEditing("exitNode")}
                    rows={[
                        {
                            label: t("clientSettingsExitNode"),
                            value: exitNodeName
                        },
                        ...(value.exitNodeSiteResourceId !== null
                            ? [
                                  {
                                      label: t("clientSettingsExitNodeMode"),
                                      value: value.exitNodeLocked
                                          ? t("clientSettingsExitNodeLocked")
                                          : t("clientSettingsExitNodeDefault")
                                  }
                              ]
                            : []),
                        {
                            label: t("clientSettingsExitNodePrecedence"),
                            value: booleanLabel(value.exitNodeTakesPrecedence)
                        }
                    ]}
                />

                <SettingsSummaryGroup
                    title={t("clientSettingsSectionAdvanced")}
                    description={t("clientSettingsSectionAdvancedDescription")}
                    disabled={cardsDisabled}
                    onEdit={() => setEditing("advanced")}
                    rows={[
                        {
                            label: t("clientSettingsMtu"),
                            value: textLabel(value.mtu)
                        },
                        {
                            label: t("clientSettingsPreferLocalRoutes"),
                            value: booleanLabel(value.preferLocalRoutes)
                        }
                    ]}
                />
            </div>

            {editing === "dns" && (
                <DnsSettingsCredenza
                    value={value}
                    onApply={apply}
                    onClose={() => setEditing(null)}
                />
            )}
            {editing === "exitNode" && (
                <ExitNodeSettingsCredenza
                    value={value}
                    gateways={gateways}
                    onApply={apply}
                    onClose={() => setEditing(null)}
                />
            )}
            {editing === "advanced" && (
                <AdvancedSettingsCredenza
                    value={value}
                    onApply={apply}
                    onClose={() => setEditing(null)}
                />
            )}
        </div>
    );
}

type SectionCredenzaProps = {
    value: RoleClientSettingsValues;
    onApply: (changes: Partial<RoleClientSettingsValues>) => void;
    onClose: () => void;
};

// The Credenza is portaled, but React still bubbles its submit event up to the
// role form it is rendered inside, so stop it here.
function isolatedSubmit<T extends FieldValues>(
    form: UseFormReturn<T>,
    onValid: (values: T) => void
) {
    return (e: FormEvent<HTMLFormElement>) => {
        e.stopPropagation();
        return form.handleSubmit(onValid)(e);
    };
}

function SectionCredenza(
    props: Omit<Parameters<typeof SettingsGroupCredenza>[0], "docsUrl">
) {
    return (
        <SettingsGroupCredenza {...props} docsUrl={CLIENT_SETTINGS_DOCS_URL} />
    );
}

function ManagedBooleanField<T extends FieldValues>({
    form,
    name,
    label,
    description
}: {
    form: UseFormReturn<T>;
    name: Path<T>;
    label: string;
    description: string;
}) {
    const t = useTranslations();
    return (
        <FormField
            control={form.control}
            name={name}
            render={({ field }) => (
                <FormItem>
                    <FormLabel>{label}</FormLabel>
                    <OptionSelect<ManagedBoolean>
                        options={[
                            {
                                value: "unmanaged",
                                label: t("clientSettingsUnmanaged")
                            },
                            { value: "on", label: t("clientSettingsOn") },
                            { value: "off", label: t("clientSettingsOff") }
                        ]}
                        value={field.value as ManagedBoolean}
                        onChange={field.onChange}
                        cols={3}
                    />
                    <FormDescription>{description}</FormDescription>
                    <FormMessage />
                </FormItem>
            )}
        />
    );
}

function DnsSettingsCredenza({
    value,
    onApply,
    onClose
}: SectionCredenzaProps) {
    const t = useTranslations();

    const isIp = (v: string) =>
        z.union([z.ipv4(), z.ipv6()]).safeParse(v).success;

    const schema = z
        .object({
            overrideDns: managedBooleanSchema,
            tunnelDns: managedBooleanSchema,
            primaryDnsChoice: z.string(),
            primaryDnsCustom: z.string().trim(),
            secondaryDnsChoice: z.string(),
            secondaryDnsCustom: z.string().trim(),
            matchDomains: z.array(
                z.object({
                    domain: z.string().trim(),
                    servers: z.string().trim(),
                    tunnel: managedBooleanSchema
                })
            )
        })
        .superRefine((values, ctx) => {
            values.matchDomains.forEach((entry, index) => {
                if (isBlankMatchDomain(entry)) return;
                if (!entry.domain) {
                    ctx.addIssue({
                        code: "custom",
                        path: ["matchDomains", index, "domain"],
                        message: t("clientSettingsMatchDomainRequired")
                    });
                }
                const servers = splitServers(entry.servers);
                if (!servers.every(isIp)) {
                    ctx.addIssue({
                        code: "custom",
                        path: ["matchDomains", index, "servers"],
                        message: t("clientSettingsMatchDomainServersInvalid")
                    });
                } else if (
                    entry.tunnel === "on" &&
                    !servers.every((s) => z.ipv4().safeParse(s).success)
                ) {
                    ctx.addIssue({
                        code: "custom",
                        path: ["matchDomains", index, "servers"],
                        message: t("clientSettingsMatchDomainServersIpv4")
                    });
                }
            });
            for (const key of ["primaryDns", "secondaryDns"] as const) {
                if (
                    values[`${key}Choice`] === DNS_CUSTOM &&
                    !isIp(values[`${key}Custom`])
                ) {
                    ctx.addIssue({
                        code: "custom",
                        path: [`${key}Custom`],
                        message: t("rulesErrorInvalidIpAddressDescription")
                    });
                }
            }
        });
    type Values = z.infer<typeof schema>;

    const primary = toDnsChoice(value.primaryDns);
    const secondary = toDnsChoice(value.secondaryDns);

    const form = useForm<Values>({
        resolver: zodResolver(schema),
        defaultValues: {
            overrideDns: toManagedBoolean(value.overrideDns),
            tunnelDns: toManagedBoolean(value.tunnelDns),
            primaryDnsChoice: primary.choice,
            primaryDnsCustom: primary.custom,
            secondaryDnsChoice: secondary.choice,
            secondaryDnsCustom: secondary.custom,
            matchDomains: (value.matchDomains ?? []).map(toMatchDomainRow)
        }
    });

    const matchDomainRows = useFieldArray({
        control: form.control,
        name: "matchDomains"
    });

    function onSubmit(values: Values) {
        const matchDomains = values.matchDomains
            .filter((entry) => !isBlankMatchDomain(entry))
            .map(fromMatchDomainRow);
        onApply({
            overrideDns: fromManagedBoolean(values.overrideDns),
            tunnelDns: fromManagedBoolean(values.tunnelDns),
            primaryDns: fromDnsChoice(
                values.primaryDnsChoice,
                values.primaryDnsCustom
            ),
            secondaryDns: fromDnsChoice(
                values.secondaryDnsChoice,
                values.secondaryDnsCustom
            ),
            matchDomains: matchDomains.length ? matchDomains : null
        });
    }

    const formId = "role-client-settings-dns-form";

    return (
        <SectionCredenza
            formId={formId}
            title={t("clientSettingsSectionDns")}
            description={t("clientSettingsSectionDnsDescription")}
            onClose={onClose}
        >
            <Form {...form}>
                <form
                    id={formId}
                    className="space-y-6"
                    onSubmit={isolatedSubmit(form, onSubmit)}
                >
                    <ManagedBooleanField
                        form={form}
                        name="overrideDns"
                        label={t("clientSettingsOverrideDns")}
                        description={t("clientSettingsOverrideDnsDescription")}
                    />
                    <ManagedBooleanField
                        form={form}
                        name="tunnelDns"
                        label={t("clientSettingsTunnelDns")}
                        description={t("clientSettingsTunnelDnsDescription")}
                    />
                    <div className="grid gap-4 sm:grid-cols-2">
                        <DnsServerField
                            form={form}
                            choiceName="primaryDnsChoice"
                            customName="primaryDnsCustom"
                            label={t("clientSettingsPrimaryDns")}
                        />
                        <DnsServerField
                            form={form}
                            choiceName="secondaryDnsChoice"
                            customName="secondaryDnsCustom"
                            label={t("clientSettingsSecondaryDns")}
                        />
                    </div>
                    <div className="space-y-3">
                        <div className="space-y-1">
                            <FormLabel>
                                {t("clientSettingsMatchDomains")}
                            </FormLabel>
                            <p className="text-sm text-muted-foreground">
                                {t("clientSettingsMatchDomainsDescription")}
                            </p>
                        </div>
                        <MatchDomainsWarning />
                        {matchDomainRows.fields.map((row, index) => (
                            <MatchDomainRowFields
                                key={row.id}
                                form={form}
                                index={index}
                                onRemove={() => matchDomainRows.remove(index)}
                            />
                        ))}
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() =>
                                matchDomainRows.append({
                                    domain: "",
                                    servers: "",
                                    tunnel: "unmanaged"
                                })
                            }
                        >
                            <Plus className="size-4" />
                            {t("clientSettingsMatchDomainAdd")}
                        </Button>
                    </div>
                </form>
            </Form>
        </SectionCredenza>
    );
}

type MatchDomainRow = {
    domain: string;
    servers: string;
    tunnel: ManagedBoolean;
};

function splitServers(servers: string): string[] {
    return servers
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
}

function isBlankMatchDomain(row: MatchDomainRow): boolean {
    return !row.domain.trim() && !row.servers.trim();
}

function toMatchDomainRow(entry: MatchDomainEntry): MatchDomainRow {
    const route = toMatchDomainRoute(entry);
    return {
        domain: route.domain,
        servers: route.servers?.join(", ") ?? "",
        tunnel: toManagedBoolean(route.tunnel ?? null)
    };
}

// Entries without servers or a Send Over Tunnel setting are saved as plain
// names, the format older API integrations read. Send Over Tunnel only applies
// to the name's own servers, so it's dropped when there are none.
function fromMatchDomainRow(row: MatchDomainRow): MatchDomainEntry {
    const servers = splitServers(row.servers);
    const tunnel = servers.length ? fromManagedBoolean(row.tunnel) : null;
    if (!servers.length && tunnel === null) return row.domain.trim();
    return {
        domain: row.domain.trim(),
        ...(servers.length ? { servers } : {}),
        ...(tunnel !== null ? { tunnel } : {})
    };
}

function MatchDomainRowFields<
    T extends FieldValues & { matchDomains: MatchDomainRow[] }
>({
    form,
    index,
    onRemove
}: {
    form: UseFormReturn<T>;
    index: number;
    onRemove: () => void;
}) {
    const t = useTranslations();
    const name = (field: keyof MatchDomainRow) =>
        `matchDomains.${index}.${field}` as Path<T>;
    const servers = useWatch({ control: form.control, name: name("servers") });
    const hasServers = splitServers(String(servers ?? "")).length > 0;

    return (
        <div className="rounded-md border p-3 space-y-3">
            <div className="flex items-start gap-2">
                <FormField
                    control={form.control}
                    name={name("domain")}
                    render={({ field }) => (
                        <FormItem className="flex-1">
                            <FormControl>
                                <Input
                                    {...field}
                                    aria-label={t(
                                        "clientSettingsMatchDomainDomain"
                                    )}
                                    placeholder={t(
                                        "clientSettingsMatchDomainDomainPlaceholder"
                                    )}
                                />
                            </FormControl>
                            <FormMessage />
                        </FormItem>
                    )}
                />
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("clientSettingsMatchDomainRemove")}
                    onClick={onRemove}
                >
                    <Trash2 className="size-4" />
                </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
                <FormField
                    control={form.control}
                    name={name("servers")}
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>
                                {t("clientSettingsMatchDomainServers")}
                            </FormLabel>
                            <FormControl>
                                <Input
                                    {...field}
                                    placeholder={t(
                                        "clientSettingsMatchDomainServersPlaceholder"
                                    )}
                                />
                            </FormControl>
                            <FormMessage />
                        </FormItem>
                    )}
                />
                <FormField
                    control={form.control}
                    name={name("tunnel")}
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>
                                {t("clientSettingsMatchDomainTunnel")}
                            </FormLabel>
                            <Select
                                value={hasServers ? field.value : "unmanaged"}
                                onValueChange={field.onChange}
                                disabled={!hasServers}
                            >
                                <FormControl>
                                    <SelectTrigger className="w-full">
                                        <SelectValue />
                                    </SelectTrigger>
                                </FormControl>
                                <SelectContent>
                                    <SelectItem value="unmanaged">
                                        {t(
                                            "clientSettingsMatchDomainTunnelDefault"
                                        )}
                                    </SelectItem>
                                    <SelectItem value="on">
                                        {t("clientSettingsOn")}
                                    </SelectItem>
                                    <SelectItem value="off">
                                        {t("clientSettingsOff")}
                                    </SelectItem>
                                </SelectContent>
                            </Select>
                            <FormMessage />
                        </FormItem>
                    )}
                />
            </div>
        </div>
    );
}

// Matches the "How lookups are routed" box in the client's Match and Route
// Names sheet, adjusted for a role, where an empty list leaves it to the user.
function MatchDomainsWarning() {
    const t = useTranslations();
    const code = (chunks: ReactNode) => (
        <code className="font-mono">{chunks}</code>
    );
    return (
        <Alert variant="warning">
            <TriangleAlert />
            <AlertTitle>
                {t("clientSettingsMatchDomainsWarningTitle")}
            </AlertTitle>
            <AlertDescription>
                <ul className="list-disc space-y-1 pl-4">
                    <li>{t("clientSettingsMatchDomainsWarningAliases")}</li>
                    <li>{t("clientSettingsMatchDomainsWarningList")}</li>
                    <li>{t("clientSettingsMatchDomainsWarningOrder")}</li>
                    <li>
                        {t.rich("clientSettingsMatchDomainsWarningServers", {
                            code
                        })}
                    </li>
                    <li>{t("clientSettingsMatchDomainsWarningTunnel")}</li>
                    <li>
                        {t.rich("clientSettingsMatchDomainsWarningWildcard", {
                            code
                        })}
                    </li>
                </ul>
            </AlertDescription>
        </Alert>
    );
}

function DnsServerField<T extends FieldValues>({
    form,
    choiceName,
    customName,
    label
}: {
    form: UseFormReturn<T>;
    choiceName: Path<T>;
    customName: Path<T>;
    label: string;
}) {
    const t = useTranslations();
    const choice = useWatch({ control: form.control, name: choiceName });

    return (
        <div className="space-y-2">
            <FormField
                control={form.control}
                name={choiceName}
                render={({ field }) => (
                    <FormItem>
                        <FormLabel>{label}</FormLabel>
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
                                <SelectItem value={DNS_UNMANAGED}>
                                    {t("clientSettingsUnmanaged")}
                                </SelectItem>
                                <SelectSeparator />
                                {PUBLIC_DNS_SERVERS.map((server) => (
                                    <SelectItem
                                        key={server.address}
                                        value={server.address}
                                    >
                                        {server.provider} ({server.address})
                                    </SelectItem>
                                ))}
                                <SelectSeparator />
                                <SelectItem value={DNS_CUSTOM}>
                                    {t("clientSettingsDnsCustom")}
                                </SelectItem>
                            </SelectContent>
                        </Select>
                        <FormMessage />
                    </FormItem>
                )}
            />
            {choice === DNS_CUSTOM && (
                <FormField
                    control={form.control}
                    name={customName}
                    render={({ field }) => (
                        <FormItem>
                            <FormControl>
                                <Input
                                    {...field}
                                    aria-label={label}
                                    placeholder={t(
                                        "clientSettingsDnsCustomPlaceholder"
                                    )}
                                />
                            </FormControl>
                            <FormMessage />
                        </FormItem>
                    )}
                />
            )}
        </div>
    );
}

function ExitNodeSettingsCredenza({
    value,
    gateways,
    onApply,
    onClose
}: SectionCredenzaProps & {
    gateways: { siteResourceId: number; name: string }[];
}) {
    const t = useTranslations();

    const schema = z.object({
        exitNode: z.string(),
        exitNodeMode: z.enum(["default", "locked"]),
        exitNodeTakesPrecedence: managedBooleanSchema
    });
    type Values = z.infer<typeof schema>;

    const form = useForm<Values>({
        resolver: zodResolver(schema),
        defaultValues: {
            exitNode: value.exitNodeSiteResourceId?.toString() ?? NO_EXIT_NODE,
            exitNodeMode: value.exitNodeLocked ? "locked" : "default",
            exitNodeTakesPrecedence: toManagedBoolean(
                value.exitNodeTakesPrecedence
            )
        }
    });

    const exitNode = useWatch({ control: form.control, name: "exitNode" });

    function onSubmit(values: Values) {
        const exitNodeSiteResourceId =
            values.exitNode === NO_EXIT_NODE ? null : Number(values.exitNode);
        onApply({
            exitNodeSiteResourceId,
            exitNodeLocked:
                exitNodeSiteResourceId !== null &&
                values.exitNodeMode === "locked",
            exitNodeTakesPrecedence: fromManagedBoolean(
                values.exitNodeTakesPrecedence
            )
        });
    }

    const formId = "role-client-settings-exit-node-form";

    return (
        <SectionCredenza
            formId={formId}
            title={t("clientSettingsSectionExitNode")}
            description={t("clientSettingsSectionExitNodeDescription")}
            onClose={onClose}
        >
            <Form {...form}>
                <form
                    id={formId}
                    className="space-y-6"
                    onSubmit={isolatedSubmit(form, onSubmit)}
                >
                    <FormField
                        control={form.control}
                        name="exitNode"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>
                                    {t("clientSettingsExitNode")}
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
                                        <SelectItem value={NO_EXIT_NODE}>
                                            {t("clientSettingsUnmanaged")}
                                        </SelectItem>
                                        {gateways.map((gateway) => (
                                            <SelectItem
                                                key={gateway.siteResourceId}
                                                value={gateway.siteResourceId.toString()}
                                            >
                                                {gateway.name}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                                <FormDescription>
                                    {t("clientSettingsExitNodeDescription")}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    {exitNode !== NO_EXIT_NODE && (
                        <FormField
                            control={form.control}
                            name="exitNodeMode"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>
                                        {t("clientSettingsExitNodeMode")}
                                    </FormLabel>
                                    <OptionSelect<"default" | "locked">
                                        options={[
                                            {
                                                value: "default",
                                                label: t(
                                                    "clientSettingsExitNodeDefault"
                                                )
                                            },
                                            {
                                                value: "locked",
                                                label: t(
                                                    "clientSettingsExitNodeLocked"
                                                )
                                            }
                                        ]}
                                        value={field.value}
                                        onChange={field.onChange}
                                        cols={2}
                                    />
                                    <FormDescription>
                                        {t(
                                            "clientSettingsExitNodeModeDescription"
                                        )}
                                    </FormDescription>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />
                    )}
                    <ManagedBooleanField
                        form={form}
                        name="exitNodeTakesPrecedence"
                        label={t("clientSettingsExitNodePrecedence")}
                        description={t(
                            "clientSettingsExitNodePrecedenceDescription"
                        )}
                    />
                </form>
            </Form>
        </SectionCredenza>
    );
}

function AdvancedSettingsCredenza({
    value,
    onApply,
    onClose
}: SectionCredenzaProps) {
    const t = useTranslations();

    const schema = z.object({
        mtu: z
            .string()
            .trim()
            .refine(
                (v) => {
                    if (v === "") return true;
                    const n = Number(v);
                    return Number.isInteger(n) && n >= 576 && n <= 65535;
                },
                { message: t("clientSettingsMtuDescription") }
            ),
        preferLocalRoutes: managedBooleanSchema
    });
    type Values = z.infer<typeof schema>;

    const form = useForm<Values>({
        resolver: zodResolver(schema),
        defaultValues: {
            mtu: value.mtu?.toString() ?? "",
            preferLocalRoutes: toManagedBoolean(value.preferLocalRoutes)
        }
    });

    function onSubmit(values: Values) {
        onApply({
            mtu: values.mtu ? Number(values.mtu) : null,
            preferLocalRoutes: fromManagedBoolean(values.preferLocalRoutes)
        });
    }

    const formId = "role-client-settings-advanced-form";

    return (
        <SectionCredenza
            formId={formId}
            title={t("clientSettingsSectionAdvanced")}
            description={t("clientSettingsSectionAdvancedDescription")}
            onClose={onClose}
        >
            <Form {...form}>
                <form
                    id={formId}
                    className="space-y-6"
                    onSubmit={isolatedSubmit(form, onSubmit)}
                >
                    <FormField
                        control={form.control}
                        name="mtu"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t("clientSettingsMtu")}</FormLabel>
                                <FormControl>
                                    <Input
                                        {...field}
                                        type="number"
                                        placeholder={t(
                                            "clientSettingsUnmanaged"
                                        )}
                                        min={576}
                                        max={65535}
                                    />
                                </FormControl>
                                <FormDescription>
                                    {t("clientSettingsMtuDescription")}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <ManagedBooleanField
                        form={form}
                        name="preferLocalRoutes"
                        label={t("clientSettingsPreferLocalRoutes")}
                        description={t(
                            "clientSettingsPreferLocalRoutesDescription"
                        )}
                    />
                </form>
            </Form>
        </SectionCredenza>
    );
}
