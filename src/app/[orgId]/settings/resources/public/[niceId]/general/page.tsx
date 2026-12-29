"use client";

import { Button } from "@/components/ui/button";
import {
    Form,
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useResourceContext } from "@app/hooks/useResourceContext";
import DomainPicker from "@app/components/DomainPicker";
import {
    SettingsContainer,
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionFooter,
    SettingsFormGrid,
    SettingsSectionForm,
    SettingsSectionHeader,
    SettingsSectionTitle,
    SettingsSubsectionDescription,
    SettingsSubsectionHeader,
    SettingsSubsectionTitle,
    SettingsFormCell
} from "@app/components/Settings";
import { SwitchInput } from "@app/components/SwitchInput";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { finalizeSubdomainSanitize } from "@app/lib/subdomain-utils";
import {
    GetResourceAuthInfoResponse,
    UpdateResourceResponse
} from "@server/routers/resource";
import { AxiosResponse } from "axios";
import { useTranslations } from "next-intl";
import { useParams, useRouter } from "next/navigation";
import { toASCII, toUnicode } from "punycode";
import {
    useActionState,
    useEffect,
    useMemo,
    useState,
    startTransition
} from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import z from "zod";
import { SharedPolicySelect } from "@app/components/shared-policy-selector";
import { useOrgContext } from "@app/hooks/useOrgContext";
import { orgQueries } from "@app/lib/queries";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { AlertCircle, ExternalLink } from "lucide-react";
import { build } from "@server/build";
import { TierFeature } from "@server/lib/billing/tierMatrix";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import UptimeAlertSection from "@app/components/UptimeAlertSection";
import { Alert, AlertDescription } from "@app/components/ui/alert";
import { useProvidedDomains } from "@app/hooks/useProvidedDomains";

export default function GeneralForm() {
    const params = useParams();
    const { org } = useOrgContext();
    const { resource, updateResource, updateAuthInfo } = useResourceContext();
    const router = useRouter();
    const t = useTranslations();

    const { env } = useEnvContext();
    const { isPaidUser } = usePaidStatus();

    const orgId = params.orgId;

    const api = createApiClient({ env });

    const hasResourcePolicies =
        build !== "oss" &&
        isPaidUser(tierMatrix[TierFeature.ResourcePolicies]);

    const [selectedSharedPolicyId, setSelectedSharedPolicyId] = useState<
        number | null
    >(resource.resourcePolicyId ?? null);

    useEffect(() => {
        setSelectedSharedPolicyId(resource.resourcePolicyId ?? null);
    }, [resource.resourcePolicyId]);

    const { data: selectedSharedPolicy } = useQuery({
        ...orgQueries.resourcePolicy({
            resourcePolicyId: selectedSharedPolicyId!
        }),
        enabled: hasResourcePolicies && selectedSharedPolicyId !== null
    });

    const [resourceFullDomain, setResourceFullDomain] = useState(
        `${resource.ssl ? "https" : "http"}://${toUnicode(resource.fullDomain || "")}`
    );

    // The host a wildcard sits under, which the resource can opt in to serving
    const [wildcardBaseHost, setWildcardBaseHost] = useState<string | null>(
        resource.wildcard && resource.fullDomain
            ? toUnicode(resource.fullDomain).slice(2)
            : null
    );

    const resourceFullDomainName = useMemo(() => {
        try {
            const url = new URL(resourceFullDomain);
            return url.hostname;
        } catch {
            return "";
        }
    }, [resourceFullDomain]);

    const GeneralFormSchema = z
        .object({
            enabled: z.boolean(),
            subdomain: z.string().optional(),
            name: z.string().min(1).max(255),
            niceId: z.string().min(1).max(255).optional(),
            domainId: z.string().optional(),
            matchBaseDomain: z.boolean(),
            requestLogging: z.boolean(),
            proxyPort: z.number().int().min(1).max(65535).optional()
        })
        .refine(
            (data) => {
                // For non-HTTP resources, proxyPort should be defined
                if (
                    !["http", "ssh", "rdp", "vnc", "inference"].includes(
                        resource.mode
                    )
                ) {
                    return data.proxyPort !== undefined;
                }
                // For HTTP resources, proxyPort should be undefined
                return data.proxyPort === undefined;
            },
            {
                message: !["http", "ssh", "rdp", "vnc", "inference"].includes(
                    resource.mode
                )
                    ? "Port number is required for non-HTTP resources"
                    : "Port number should not be set for HTTP resources",
                path: ["proxyPort"]
            }
        )
        .refine(
            (data) => {
                if (
                    ["http", "ssh", "rdp", "vnc", "inference"].includes(
                        resource.mode
                    )
                ) {
                    return !!data.domainId;
                }
                return true;
            },
            {
                message: t("domainRequired"),
                path: ["domainId"]
            }
        );

    type GeneralFormValues = z.infer<typeof GeneralFormSchema>;

    const form = useForm({
        resolver: zodResolver(GeneralFormSchema),
        defaultValues: {
            enabled: resource.enabled,
            name: resource.name,
            niceId: resource.niceId,
            subdomain: resource.subdomain ? resource.subdomain : undefined,
            domainId: resource.domainId || undefined,
            matchBaseDomain: resource.matchBaseDomain,
            requestLogging: resource.requestLogging,
            proxyPort: resource.proxyPort || undefined
        },
        mode: "onChange"
    });

    const { isLockedDomain } = useProvidedDomains();
    const domainLocked = isLockedDomain(form.watch("domainId"));

    const [, formAction, saveLoading] = useActionState(onSubmit, null);

    async function onSubmit() {
        const isValid = await form.trigger();
        if (!isValid) return;

        const data = form.getValues();
        const matchBaseDomain = !!wildcardBaseHost && data.matchBaseDomain;

        let resourcePolicyId: number | null | undefined;

        if (!["tcp", "udp", "inference"].includes(resource.mode)) {
            if (hasResourcePolicies || selectedSharedPolicyId === null) {
                resourcePolicyId = selectedSharedPolicyId;
            }
        }

        const res = await api
            .post<AxiosResponse<UpdateResourceResponse>>(
                `resource/${resource?.resourceId}`,
                {
                    enabled: data.enabled,
                    name: data.name,
                    niceId: data.niceId,
                    subdomain: data.subdomain
                        ? toASCII(
                              finalizeSubdomainSanitize(data.subdomain, true)
                          )
                        : undefined,
                    domainId: data.domainId,
                    proxyPort: data.proxyPort,
                    ...(resource.mode === "http" && {
                        matchBaseDomain: matchBaseDomain
                    }),
                    ...(!["tcp", "udp"].includes(resource.mode) && {
                        requestLogging: data.requestLogging
                    }),
                    ...(resourcePolicyId !== undefined && { resourcePolicyId })
                }
            )
            .catch((e) => {
                toast({
                    variant: "destructive",
                    title: t("resourceErrorUpdate"),
                    description: formatAxiosError(
                        e,
                        t("resourceErrorUpdateDescription")
                    )
                });
            });

        if (res && res.status === 200) {
            const updated = res.data.data;

            updateResource({
                enabled: data.enabled,
                name: data.name,
                niceId: data.niceId,
                subdomain: data.subdomain,
                fullDomain: updated.fullDomain,
                proxyPort: data.proxyPort,
                domainId: data.domainId,
                matchBaseDomain,
                ...(!["tcp", "udp"].includes(resource.mode) && {
                    requestLogging: data.requestLogging
                }),
                ...(resourcePolicyId !== undefined && {
                    resourcePolicyId
                })
            });

            if (resourcePolicyId !== undefined) {
                const authRes = await api
                    .get<AxiosResponse<GetResourceAuthInfoResponse>>(
                        `/resource/${resource.resourceGuid}/auth`
                    )
                    .catch(() => null);

                if (authRes?.status === 200) {
                    updateAuthInfo(authRes.data.data);
                }
            }

            toast({
                title: t("resourceUpdated"),
                description: t("resourceUpdatedDescription")
            });

            if (data.niceId && data.niceId !== resource?.niceId) {
                router.replace(
                    `/${updated.orgId}/settings/resources/public/${data.niceId}/general`
                );
            }

            router.refresh();
        }
    }

    return (
        <>
            <SettingsContainer>
                {resource?.resourceId &&
                    resource?.orgId &&
                    resource.mode == "http" && (
                        <UptimeAlertSection
                            orgId={resource.orgId}
                            resourceId={resource.resourceId}
                            startingName={resource.name}
                        />
                    )}
                <SettingsSection>
                    <SettingsSectionHeader>
                        <SettingsSectionTitle>
                            {t("resourceGeneral")}
                        </SettingsSectionTitle>
                        <SettingsSectionDescription>
                            {t("resourceGeneralDescription")}
                            {resource.mode === "inference" ? (
                                <>
                                    {" "}
                                    {t.rich(
                                        "resourceGeneralAiClientConfigDescription",
                                        {
                                            configLink: (chunks) => (
                                                <Link
                                                    href={`/${resource.orgId}?openResource=${encodeURIComponent(resource.niceId)}&openResourceQuery=${encodeURIComponent(resource.name)}`}
                                                    className="text-primary hover:underline inline-flex items-center gap-1"
                                                >
                                                    {chunks}
                                                    <ExternalLink className="size-3.5 shrink-0" />
                                                </Link>
                                            )
                                        }
                                    )}
                                </>
                            ) : null}
                        </SettingsSectionDescription>
                    </SettingsSectionHeader>

                    <SettingsSectionBody>
                        <SettingsSectionForm variant="half">
                            <Form {...form}>
                                <form
                                    onSubmit={(e) => {
                                        e.preventDefault();
                                        startTransition(() => {
                                            formAction();
                                        });
                                    }}
                                    id="general-settings-form"
                                >
                                    <SettingsFormGrid>
                                        {domainLocked && (
                                            <SettingsFormCell span="full">
                                                <Alert variant="warning">
                                                    <AlertCircle className="h-4 w-4" />
                                                    <AlertDescription>
                                                        {t.rich(
                                                            "resourceProvidedDomainLockedUpgrade",
                                                            {
                                                                billingLink: (
                                                                    chunks
                                                                ) => (
                                                                    <Link
                                                                        href={`/${resource.orgId}/settings/billing`}
                                                                        className="underline"
                                                                    >
                                                                        {chunks}
                                                                    </Link>
                                                                )
                                                            }
                                                        )}
                                                    </AlertDescription>
                                                </Alert>
                                            </SettingsFormCell>
                                        )}
                                        <SettingsFormCell span="full">
                                            <FormField
                                                control={form.control}
                                                name="enabled"
                                                render={() => (
                                                    <FormItem>
                                                        <FormControl>
                                                            <SwitchInput
                                                                id="enable-resource"
                                                                disabled={
                                                                    domainLocked &&
                                                                    !form.watch(
                                                                        "enabled"
                                                                    )
                                                                }
                                                                defaultChecked={
                                                                    resource.enabled
                                                                }
                                                                label={t(
                                                                    "resourceEnable"
                                                                )}
                                                                onCheckedChange={(
                                                                    val
                                                                ) =>
                                                                    form.setValue(
                                                                        "enabled",
                                                                        val
                                                                    )
                                                                }
                                                            />
                                                        </FormControl>
                                                        <FormDescription>
                                                            {t(
                                                                "disabledResourceDescription"
                                                            )}
                                                        </FormDescription>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />
                                        </SettingsFormCell>

                                        <SettingsFormCell span="half">
                                            <FormField
                                                control={form.control}
                                                name="name"
                                                render={({ field }) => (
                                                    <FormItem>
                                                        <FormLabel>
                                                            {t("name")}
                                                        </FormLabel>
                                                        <FormControl>
                                                            <Input
                                                                {...field}
                                                            />
                                                        </FormControl>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />
                                        </SettingsFormCell>

                                        <SettingsFormCell span="half">
                                            <FormField
                                                control={form.control}
                                                name="niceId"
                                                render={({ field }) => (
                                                    <FormItem>
                                                        <FormLabel>
                                                            {t("identifier")}
                                                        </FormLabel>
                                                        <FormControl>
                                                            <Input
                                                                {...field}
                                                                placeholder={t(
                                                                    "enterIdentifier"
                                                                )}
                                                            />
                                                        </FormControl>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />
                                        </SettingsFormCell>

                                        {!["http", "ssh", "rdp", "vnc", "inference"].includes(
                                            resource.mode
                                        ) && (
                                            <SettingsFormCell span="half">
                                                <FormField
                                                    control={form.control}
                                                    name="proxyPort"
                                                    render={({ field }) => (
                                                        <FormItem>
                                                            <FormLabel>
                                                                {t(
                                                                    "resourcePortNumber"
                                                                )}
                                                            </FormLabel>
                                                            <FormControl>
                                                                <Input
                                                                    type="number"
                                                                    value={
                                                                        field.value !==
                                                                        undefined
                                                                            ? String(
                                                                                  field.value
                                                                              )
                                                                            : ""
                                                                    }
                                                                    onChange={(
                                                                        e
                                                                    ) =>
                                                                        field.onChange(
                                                                            e
                                                                                .target
                                                                                .value
                                                                                ? parseInt(
                                                                                      e
                                                                                          .target
                                                                                          .value
                                                                                  )
                                                                                : undefined
                                                                        )
                                                                    }
                                                                />
                                                            </FormControl>
                                                            <FormMessage />
                                                            <FormDescription>
                                                                {t(
                                                                    "resourcePortNumberDescription"
                                                                )}
                                                            </FormDescription>
                                                        </FormItem>
                                                    )}
                                                />
                                            </SettingsFormCell>
                                        )}

                                        {["http", "ssh", "rdp", "vnc", "inference"].includes(
                                            resource.mode
                                        ) && (
                                            <SettingsFormCell span="full">
                                                <FormField
                                                    control={form.control}
                                                    name="domainId"
                                                    render={() => (
                                                        <FormItem>
                                                            <div id="resource-domain-picker">
                                                                <DomainPicker
                                                                    allowWildcard={
                                                                        resource.mode !==
                                                                        "inference"
                                                                    }
                                                                    key={
                                                                        resource.resourceId
                                                                    }
                                                                    orgId={
                                                                        orgId as string
                                                                    }
                                                                    cols={2}
                                                                    defaultSubdomain={
                                                                        form.watch(
                                                                            "subdomain"
                                                                        ) ??
                                                                        undefined
                                                                    }
                                                                    defaultDomainId={
                                                                        form.watch(
                                                                            "domainId"
                                                                        ) ??
                                                                        undefined
                                                                    }
                                                                    defaultFullDomain={
                                                                        resourceFullDomainName ||
                                                                        undefined
                                                                    }
                                                                    onDomainChange={(
                                                                        res
                                                                    ) => {
                                                                        if (
                                                                            res ===
                                                                            null
                                                                        ) {
                                                                            form.setValue(
                                                                                "domainId",
                                                                                undefined,
                                                                                {
                                                                                    shouldValidate:
                                                                                        true
                                                                                }
                                                                            );
                                                                            form.setValue(
                                                                                "subdomain",
                                                                                undefined
                                                                            );
                                                                            setResourceFullDomain(
                                                                                `${resource.ssl ? "https" : "http"}://`
                                                                            );
                                                                            setWildcardBaseHost(
                                                                                null
                                                                            );
                                                                            return;
                                                                        }
                                                                        form.setValue(
                                                                            "domainId",
                                                                            res.domainId,
                                                                            {
                                                                                shouldValidate:
                                                                                    true
                                                                            }
                                                                        );
                                                                        form.setValue(
                                                                            "subdomain",
                                                                            res.subdomain ??
                                                                                undefined
                                                                        );
                                                                        setResourceFullDomain(
                                                                            `${resource.ssl ? "https" : "http"}://${toUnicode(res.fullDomain)}`
                                                                        );
                                                                        setWildcardBaseHost(
                                                                            res.wildcard
                                                                                ? toUnicode(
                                                                                      res.fullDomain
                                                                                  ).slice(
                                                                                      2
                                                                                  )
                                                                                : null
                                                                        );
                                                                    }}
                                                                />
                                                            </div>
                                                            <FormMessage />
                                                        </FormItem>
                                                    )}
                                                />
                                            </SettingsFormCell>
                                        )}

                                        {resource.mode === "http" &&
                                            wildcardBaseHost && (
                                                <SettingsFormCell span="full">
                                                    <FormField
                                                        control={form.control}
                                                        name="matchBaseDomain"
                                                        render={({ field }) => (
                                                            <FormItem>
                                                                <FormControl>
                                                                    <SwitchInput
                                                                        id="match-base-domain"
                                                                        checked={
                                                                            field.value
                                                                        }
                                                                        label={t(
                                                                            "resourceMatchBaseDomain",
                                                                            {
                                                                                host: wildcardBaseHost
                                                                            }
                                                                        )}
                                                                        onCheckedChange={
                                                                            field.onChange
                                                                        }
                                                                    />
                                                                </FormControl>
                                                                <FormDescription>
                                                                    {t(
                                                                        "resourceMatchBaseDomainDescription",
                                                                        {
                                                                            host: wildcardBaseHost
                                                                        }
                                                                    )}
                                                                </FormDescription>
                                                            </FormItem>
                                                        )}
                                                    />
                                                </SettingsFormCell>
                                            )}
                                        {!["tcp", "udp"].includes(
                                            resource.mode
                                        ) && (
                                            <SettingsFormCell span="full">
                                                <FormField
                                                    control={form.control}
                                                    name="requestLogging"
                                                    render={({ field }) => (
                                                        <FormItem>
                                                            <FormControl>
                                                                <SwitchInput
                                                                    id="request-logging-toggle"
                                                                    checked={
                                                                        field.value
                                                                    }
                                                                    label={t(
                                                                        "resourceRequestLogging"
                                                                    )}
                                                                    description={t(
                                                                        "resourceRequestLoggingDescription"
                                                                    )}
                                                                    onCheckedChange={
                                                                        field.onChange
                                                                    }
                                                                />
                                                            </FormControl>
                                                        </FormItem>
                                                    )}
                                                />
                                            </SettingsFormCell>
                                        )}
                                        {!["tcp", "udp", "inference"].includes(
                                            resource.mode
                                        ) &&
                                            !env.flags
                                                .disableEnterpriseFeatures && (
                                            <>
                                                <SettingsFormCell span="full">
                                                    <SettingsSubsectionHeader>
                                                        <SettingsSubsectionTitle>
                                                            {t(
                                                                "resourceGeneralAuthenticationAccessSubsection"
                                                            )}
                                                        </SettingsSubsectionTitle>
                                                        <SettingsSubsectionDescription>
                                                            {t(
                                                                "resourceGeneralAuthenticationAccessSubsectionDescription"
                                                            )}
                                                        </SettingsSubsectionDescription>
                                                    </SettingsSubsectionHeader>
                                                </SettingsFormCell>
                                                <SettingsFormCell span="half">
                                                    <div className="space-y-2">
                                                        <FormLabel>
                                                            {t("sharedPolicy")}
                                                        </FormLabel>
                                                        <SharedPolicySelect
                                                        key={
                                                            resource.resourcePolicyId ??
                                                            "none"
                                                        }
                                                        orgId={org.org.orgId}
                                                        value={
                                                            selectedSharedPolicyId
                                                        }
                                                        onChange={
                                                            setSelectedSharedPolicyId
                                                        }
                                                        />
                                                        <FormDescription>
                                                            {selectedSharedPolicyId ===
                                                            null
                                                                ? t(
                                                                      "resourceSharedPolicyOwnDescription"
                                                                  )
                                                                : selectedSharedPolicy
                                                                  ? t.rich(
                                                                        "resourceSharedPolicyInheritedDescription",
                                                                        {
                                                                            policyName:
                                                                                selectedSharedPolicy.name,
                                                                            policyLink:
                                                                                (
                                                                                    chunks
                                                                                ) => (
                                                                                    <Link
                                                                                        href={`/${org.org.orgId}/settings/policies/resources/public/${selectedSharedPolicy.niceId}/general`}
                                                                                        className="text-primary hover:underline"
                                                                                    >
                                                                                        {
                                                                                            chunks
                                                                                        }
                                                                                    </Link>
                                                                                )
                                                                        }
                                                                    )
                                                                  : null}
                                                        </FormDescription>
                                                    </div>
                                                </SettingsFormCell>
                                            </>
                                        )}
                                    </SettingsFormGrid>
                                </form>
                            </Form>
                        </SettingsSectionForm>
                    </SettingsSectionBody>

                    <SettingsSectionFooter>
                        <Button
                            type="submit"
                            loading={saveLoading}
                            disabled={saveLoading}
                            form="general-settings-form"
                        >
                            {t("saveSettings")}
                        </Button>
                    </SettingsSectionFooter>
                </SettingsSection>
            </SettingsContainer>
        </>
    );
}
