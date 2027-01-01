"use client";

import CopyTextBox from "@app/components/CopyTextBox";
import LearnMoreLink from "@app/components/LearnMoreLink";
import {
    SshDocsLink,
    SshSettingLabel
} from "@app/components/SshServerSettingsFields";
import { PUBLIC_RESOURCE_TYPE_DOCS } from "@app/lib/docsLinks";
import DomainPicker from "@app/components/DomainPicker";
import {
    SettingsContainer,
    SettingsFormCell,
    SettingsFormGrid,
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionForm,
    SettingsSectionHeader,
    SettingsSectionTitle,
    SettingsSubsectionDescription,
    SettingsSubsectionHeader,
    SettingsSubsectionTitle
} from "@app/components/Settings";
import HeaderTitle from "@app/components/SettingsSectionTitle";
import {
    DescribedSelect,
    type DescribedSelectOption
} from "@app/components/DescribedSelect";
import {
    StrategySelect,
    type StrategyOption
} from "@app/components/StrategySelect";
import { BrowserGatewayTargetForm } from "@app/components/BrowserGatewayTargetForm";
import { SwitchInput } from "@app/components/SwitchInput";
import {
    SitesSelector,
    type SelectedSite
} from "@app/components/site-selector";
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
import { Label } from "@app/components/ui/label";
import {
    Popover,
    PopoverContent,
    PopoverTrigger
} from "@app/components/ui/popover";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import {
    createBrowserGatewayTargetFormSchema,
    createSshSettingsFormSchema,
    selectedSiteSchema,
    type SshSettingsFormValues
} from "@app/lib/browserGatewayTargetFormSchema";
import { orgQueries } from "@app/lib/queries";
import { finalizeSubdomainSanitize } from "@app/lib/subdomain-utils";
import { zodResolver } from "@hookform/resolvers/zod";
import { build } from "@server/build";
import { Resource } from "@server/db";
import { isTargetValid } from "@server/lib/validators";
import { ListRemoteExitNodesResponse } from "@server/routers/remoteExitNode/types";
import { useQuery } from "@tanstack/react-query";
import {
    LocalTarget,
    ProxyResourceTargetsForm
} from "@app/app/[orgId]/settings/resources/public/ProxyResourceTargetsForm";
import {
    AiProvidersSelector,
    type SelectedAiProvider
} from "@app/components/AiProvidersSelector";
import { AxiosResponse } from "axios";
import { ChevronsUpDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { toASCII } from "punycode";
import {
    useMemo,
    useState,
    useEffect
} from "react";
import { useForm, type Resolver } from "react-hook-form";
import { createRdpEntraDeviceFormSchema } from "@app/lib/rdpEntraDeviceForm";
import { z } from "zod";

type TranslateFn = (key: string) => string;

function createBaseResourceFormSchema(t: TranslateFn) {
    return z.object({
        name: z
            .string()
            .min(1, { message: t("nameRequired") })
            .max(255, {
                message: t("createInternalResourceDialogNameMaxLength")
            }),
        http: z.boolean()
    });
}

function createHttpResourceFormSchema(t: TranslateFn) {
    return z.object({
        domainId: z.string().min(1, { message: t("domainRequired") }),
        subdomain: z.string().optional(),
        matchBaseDomain: z.boolean().optional()
    });
}

function createTcpUdpResourceFormSchema(t: TranslateFn) {
    return z.object({
        protocol: z.string(),
        proxyPort: z
            .number({ error: t("proxyPortRequired") })
            .int({ error: t("healthCheckPortInvalid") })
            .min(1, { message: t("healthCheckPortInvalid") })
            .max(65535, { message: t("healthCheckPortInvalid") })
    });
}

function createSshDaemonPortSchema(t: TranslateFn) {
    return z.object({
        authDaemonPort: z.string().refine(
            (val) => {
                if (!val) return true;
                const n = Number(val);
                return Number.isInteger(n) && n >= 1 && n <= 65535;
            },
            { message: t("healthCheckPortInvalid") }
        )
    });
}

function createAddTargetSchema(t: TranslateFn) {
    return z
        .object({
            ip: z.string().refine(isTargetValid, {
                message: t("targetErrorInvalidIpDescription")
            }),
            method: z.string().nullable(),
            port: z.coerce
                .number<number>({ error: t("targetErrorInvalidPortDescription") })
                .int({ error: t("targetErrorInvalidPortDescription") })
                .positive({ error: t("targetErrorInvalidPortDescription") }),
            siteId: z
                .int({ error: t("siteRequired") })
                .positive({ error: t("siteRequired") }),
            path: z.string().optional().nullable(),
            pathMatchType: z
                .enum(["exact", "prefix", "regex"])
                .optional()
                .nullable(),
            rewritePath: z.string().optional().nullable(),
            rewritePathType: z
                .enum(["exact", "prefix", "regex", "stripPrefix"])
                .optional()
                .nullable(),
            priority: z
                .int()
                .min(1, { message: t("healthCheckPortInvalid") })
                .max(1000, { message: t("healthCheckPortInvalid") })
                .optional()
        })
        .refine(
            (data) => {
                if (data.path && !data.pathMatchType) {
                    return false;
                }
                if (data.pathMatchType && !data.path) {
                    return false;
                }
                if (data.path && data.pathMatchType) {
                    switch (data.pathMatchType) {
                        case "exact":
                        case "prefix":
                            return data.path.startsWith("/");
                        case "regex":
                            try {
                                new RegExp(data.path);
                                return true;
                            } catch {
                                return false;
                            }
                    }
                }
                return true;
            },
            {
                message: t("invalidPathConfiguration")
            }
        )
        .refine(
            (data) => {
                if (data.rewritePath && !data.rewritePathType) {
                    return false;
                }
                if (data.rewritePathType && !data.rewritePath) {
                    if (data.rewritePathType !== "stripPrefix") {
                        return false;
                    }
                }
                return true;
            },
            {
                message: t("invalidRewritePathConfiguration")
            }
        );
}

type NewResourceType = "http" | "ssh" | "rdp" | "vnc" | "tcp" | "udp" | "inference";

type CreateBgTargetFormValues = SshSettingsFormValues;

export default function Page() {
    const { env } = useEnvContext();
    const api = createApiClient({ env });
    const { orgId } = useParams();
    const router = useRouter();
    const t = useTranslations();

    const { data: sites = [], isLoading: loadingPage } = useQuery(
        orgQueries.sites({ orgId: orgId as string })
    );

    const { isPaidUser } = usePaidStatus();

    const [remoteExitNodes, setRemoteExitNodes] = useState<
        ListRemoteExitNodesResponse["remoteExitNodes"]
    >([]);
    const [loadingExitNodes, setLoadingExitNodes] = useState(build === "saas");

    const [createLoading, setCreateLoading] = useState(false);
    const [showSnippets, setShowSnippets] = useState(false);
    const [niceId, setNiceId] = useState<string>("");

    // Resource type state
    // ?type=inference starts on the AI gateway type (AI governance add menu).
    const searchParams = useSearchParams();
    const [resourceType, setResourceType] = useState<NewResourceType>(() =>
        searchParams.get("type") === "inference" ? "inference" : "http"
    );

    // Target management state (managed by ProxyResourceTargetsForm; mirrored here for onSubmit)
    const [targets, setTargets] = useState<LocalTarget[]>([]);
    const [selectedProviders, setSelectedProviders] = useState<
        SelectedAiProvider[]
    >([]);
    const [allowAiTranslation, setAllowAiTranslation] = useState(true);

    // SSH-specific state
    const [sshServerMode, setSshServerMode] = useState<"standard" | "native">(
        "native"
    );
    const [pamMode, setPamMode] = useState<"passthrough" | "push">(
        "passthrough"
    );
    const [standardDaemonLocation, setStandardDaemonLocation] = useState<
        "site" | "remote"
    >("site");
    const [nativeSelectedSite, setNativeSelectedSite] =
        useState<SelectedSite | null>(null);
    const [nativeSiteOpen, setNativeSiteOpen] = useState(false);

    useEffect(() => {
        if (build !== "saas") return;

        const fetchExitNodes = async () => {
            try {
                const res = await api.get<
                    AxiosResponse<ListRemoteExitNodesResponse>
                >(`/org/${orgId}/remote-exit-nodes`);
                if (res && res.status === 200) {
                    setRemoteExitNodes(res.data.data.remoteExitNodes);
                }
            } catch (e) {
                console.error("Failed to fetch remote exit nodes:", e);
            } finally {
                setLoadingExitNodes(false);
            }
        };

        fetchExitNodes();
    }, [orgId]);

    // Derived flags
    const isHttpResource = resourceType !== "tcp" && resourceType !== "udp";
    const isNative = sshServerMode === "native";
    const showDaemonLocation =
        resourceType === "ssh" && !isNative && pamMode === "push";
    const showDaemonPort =
        resourceType === "ssh" &&
        !isNative &&
        pamMode === "push" &&
        standardDaemonLocation === "remote";

    const bgTargetFormSchema = useMemo(() => {
        if (resourceType === "ssh" && !isNative) {
            return createSshSettingsFormSchema(t, { isNative: false });
        }
        if (resourceType === "rdp" || resourceType === "vnc") {
            return createBrowserGatewayTargetFormSchema(t);
        }
        return z.object({
            selectedSites: z.array(selectedSiteSchema),
            selectedSite: selectedSiteSchema.nullable(),
            destination: z.string(),
            destinationPort: z.string(),
            pamMode: z.enum(["passthrough", "push"]),
            standardDaemonLocation: z.enum(["site", "remote"])
        });
    }, [resourceType, isNative, t]);

    const bgTargetForm = useForm<CreateBgTargetFormValues>({
        resolver: zodResolver(
            bgTargetFormSchema
        ) as unknown as Resolver<CreateBgTargetFormValues>,
        defaultValues: {
            selectedSites: [],
            selectedSite: null,
            selectedNativeSite: null,
            destination: "",
            destinationPort: "22",
            pamMode: "passthrough",
            standardDaemonLocation: "site",
            authDaemonPort: "22123"
        }
    });

    // Whether raw (TCP/UDP) resources are available
    const rawResourcesAllowed =
        env.flags.allowRawResources &&
        (build !== "saas" || remoteExitNodes.length > 0);

    const availableTypes = useMemo((): NewResourceType[] => {
        const base: NewResourceType[] = [
            "http",
            "inference",
            "ssh",
            "rdp",
            "vnc"
        ];
        if (rawResourcesAllowed) {
            base.push("tcp", "udp");
        }
        return base;
    }, [rawResourcesAllowed]);

    useEffect(() => {
        if (!availableTypes.includes(resourceType)) {
            setResourceType("http");
        }
    }, [availableTypes, resourceType]);

    const baseResourceFormSchema = useMemo(
        () => createBaseResourceFormSchema(t),
        [t]
    );
    const httpResourceFormSchema = useMemo(
        () => createHttpResourceFormSchema(t),
        [t]
    );
    const tcpUdpResourceFormSchema = useMemo(
        () => createTcpUdpResourceFormSchema(t),
        [t]
    );
    const sshDaemonPortSchema = useMemo(
        () => createSshDaemonPortSchema(t),
        [t]
    );
    const addTargetSchema = useMemo(() => createAddTargetSchema(t), [t]);
    const rdpEntraDeviceSchema = useMemo(
        () => createRdpEntraDeviceFormSchema(t),
        [t]
    );

    const baseForm = useForm({
        resolver: zodResolver(baseResourceFormSchema),
        defaultValues: {
            name: "",
            http: true
        }
    });

    const httpForm = useForm({
        resolver: zodResolver(httpResourceFormSchema),
        defaultValues: {}
    });

    // The host a wildcard sits under, which the resource can opt in to serving
    const [wildcardBaseHost, setWildcardBaseHost] = useState<string | null>(
        null
    );

    const tcpUdpForm = useForm({
        resolver: zodResolver(tcpUdpResourceFormSchema),
        defaultValues: {
            protocol: "tcp",
            proxyPort: undefined
        }
    });

    const sshDaemonPortForm = useForm({
        resolver: zodResolver(sshDaemonPortSchema),
        defaultValues: {
            authDaemonPort: "22123"
        }
    });

    const rdpEntraDeviceForm = useForm({
        resolver: zodResolver(rdpEntraDeviceSchema),
        defaultValues: {
            rdpEntraDeviceId: ""
        }
    });

    useEffect(() => {
        const defaultPort =
            resourceType === "rdp"
                ? "3389"
                : resourceType === "vnc"
                  ? "5900"
                  : "22";
        bgTargetForm.reset({
            selectedSites: [],
            selectedSite: null,
            selectedNativeSite: null,
            destination: "",
            destinationPort: defaultPort,
            pamMode,
            standardDaemonLocation,
            authDaemonPort: sshDaemonPortForm.getValues().authDaemonPort
        });
        setNativeSelectedSite(null);
    }, [resourceType]);

    useEffect(() => {
        bgTargetForm.setValue("pamMode", pamMode);
        bgTargetForm.setValue("standardDaemonLocation", standardDaemonLocation);
    }, [pamMode, standardDaemonLocation]);

    // Sync form http field with resourceType
    useEffect(() => {
        baseForm.setValue("http", isHttpResource);
        if (resourceType === "tcp") {
            tcpUdpForm.setValue("protocol", "tcp");
        } else if (resourceType === "udp") {
            tcpUdpForm.setValue("protocol", "udp");
        }
    }, [resourceType, isHttpResource]);

    const areAllTargetsValid = () => {
        if (targets.length === 0) return true;

        return targets.every((target) => {
            try {
                const isHttp = resourceType === "http";
                const targetData: any = {
                    ip: target.ip,
                    method: target.method,
                    port: target.port,
                    siteId: target.siteId,
                    path: target.path,
                    pathMatchType: target.pathMatchType,
                    rewritePath: target.rewritePath,
                    rewritePathType: target.rewritePathType
                };

                if (isHttp) {
                    targetData.priority = target.priority;
                }

                addTargetSchema.parse(targetData);
                return true;
            } catch {
                return false;
            }
        });
    };

    async function onSubmit() {
        setCreateLoading(true);
        const baseData = baseForm.getValues();

        try {
            const payload: any = {
                name: baseData.name,
                http: isHttpResource
            };

            let sanitizedSubdomain: string | undefined;

            if (isHttpResource) {
                const httpData = httpForm.getValues();

                sanitizedSubdomain = httpData.subdomain
                    ? finalizeSubdomainSanitize(httpData.subdomain, true)
                    : undefined;

                Object.assign(payload, {
                    subdomain: sanitizedSubdomain
                        ? toASCII(sanitizedSubdomain)
                        : undefined,
                    domainId: httpData.domainId,
                    protocol: "tcp",
                    mode: resourceType,
                    ...(resourceType === "http" &&
                        wildcardBaseHost &&
                        httpData.matchBaseDomain && {
                            matchBaseDomain: true
                        })
                });

                if (resourceType === "inference") {
                    Object.assign(payload, {
                        aiProviders: selectedProviders.map((provider) => ({
                            providerId: parseInt(provider.id, 10)
                        })),
                        allowAiTranslation
                    });
                } else if (resourceType === "ssh") {
                    const effectiveMode = isNative
                        ? "native"
                        : standardDaemonLocation;
                    const portVal =
                        sshDaemonPortForm.getValues().authDaemonPort;
                    const effectivePort =
                        !isNative &&
                        standardDaemonLocation === "remote" &&
                        pamMode === "push" &&
                        portVal
                            ? Number(portVal)
                            : undefined;

                    Object.assign(payload, {
                        pamMode,
                        authDaemonMode: effectiveMode,
                        authDaemonPort: effectivePort || undefined
                    });
                } else if (resourceType === "rdp") {
                    const rdpEntraDeviceId = rdpEntraDeviceForm
                        .getValues()
                        .rdpEntraDeviceId.trim();
                    if (rdpEntraDeviceId) {
                        Object.assign(payload, { rdpEntraDeviceId });
                    }
                }
            } else {
                const tcpUdpData = tcpUdpForm.getValues();
                Object.assign(payload, {
                    protocol: tcpUdpData.protocol,
                    proxyPort: tcpUdpData.proxyPort
                });
            }

            const res = await api
                .put<
                    AxiosResponse<Resource>
                >(`/org/${orgId}/resource/`, payload)
                .catch((e) => {
                    toast({
                        variant: "destructive",
                        title: t("resourceErrorCreate"),
                        description: formatAxiosError(
                            e,
                            t("resourceErrorCreateDescription")
                        )
                    });
                });

            if (res && res.status === 201) {
                const id = res.data.data.resourceId;
                const newNiceId = res.data.data.niceId;
                setNiceId(newNiceId);

                if (resourceType === "inference") {
                    router.push(
                        `/${orgId}/settings/resources/public/${newNiceId}/general`
                    );
                } else if (resourceType === "http") {
                    if (targets.length > 0) {
                        try {
                            for (const target of targets) {
                                const data: any = {
                                    ip: target.ip,
                                    port: target.port,
                                    method: target.method,
                                    enabled: target.enabled,
                                    siteId: target.siteId,
                                    hcEnabled: target.hcEnabled,
                                    hcPath: target.hcPath || null,
                                    hcMethod: target.hcMethod || null,
                                    hcInterval: target.hcInterval || null,
                                    hcTimeout: target.hcTimeout || null,
                                    hcHeaders: target.hcHeaders || null,
                                    hcScheme: target.hcScheme || null,
                                    hcHostname: target.hcHostname || null,
                                    hcPort: target.hcPort || null,
                                    hcFollowRedirects:
                                        target.hcFollowRedirects || null,
                                    hcStatus: target.hcStatus || null,
                                    hcUnhealthyInterval:
                                        target.hcUnhealthyInterval || null,
                                    hcMode: target.hcMode || null,
                                    hcTlsServerName: target.hcTlsServerName,
                                    hcHealthyThreshold:
                                        target.hcHealthyThreshold || null,
                                    hcUnhealthyThreshold:
                                        target.hcUnhealthyThreshold || null,
                                    path: target.path,
                                    pathMatchType: target.pathMatchType,
                                    rewritePath: target.rewritePath,
                                    rewritePathType: target.rewritePathType,
                                    priority: target.priority
                                };
                                await api.put(`/resource/${id}/target`, data);
                            }
                        } catch (targetError) {
                            console.error(
                                "Error creating targets:",
                                targetError
                            );
                            toast({
                                variant: "destructive",
                                title: t("targetErrorCreate"),
                                description: formatAxiosError(
                                    targetError,
                                    t("targetErrorCreateDescription")
                                )
                            });
                        }
                    }
                    router.push(
                        `/${orgId}/settings/resources/public/${newNiceId}`
                    );
                } else if (resourceType === "ssh") {
                    if (isNative) {
                        if (nativeSelectedSite) {
                            await api.put(
                                `/resource/${id}/target`,
                                {
                                    siteId: nativeSelectedSite.siteId,
                                    mode: "ssh",
                                    ip: "localhost",
                                    port: 22,
                                    hcEnabled: false
                                }
                            );
                        }
                    } else {
                        const bgValues = bgTargetForm.getValues();
                        const useMultiSite =
                            standardDaemonLocation !== "site" ||
                            pamMode === "passthrough";
                        const sitesToCreate = useMultiSite
                            ? bgValues.selectedSites
                            : bgValues.selectedSite
                              ? [bgValues.selectedSite]
                              : [];
                        for (const site of sitesToCreate) {
                            await api.put(
                                `/resource/${id}/target`,
                                {
                                    siteId: site.siteId,
                                    mode: "ssh",
                                    ip: bgValues.destination,
                                    port: Number(bgValues.destinationPort),
                                    hcEnabled: false
                                }
                            );
                        }
                    }

                    router.push(
                        `/${orgId}/settings/resources/public/${newNiceId}`
                    );
                } else if (resourceType === "rdp" || resourceType === "vnc") {
                    const bgValues = bgTargetForm.getValues();
                    for (const site of bgValues.selectedSites) {
                        await api.put(
                            `/resource/${id}/target`,
                            {
                                siteId: site.siteId,
                                mode: resourceType,
                                ip: bgValues.destination,
                                port: Number(bgValues.destinationPort),
                                hcEnabled: false
                            }
                         );
                    }

                    router.push(
                        `/${orgId}/settings/resources/public/${newNiceId}`
                    );
                } else {
                    // TCP / UDP — create targets then show snippets
                    if (targets.length > 0) {
                        try {
                            for (const target of targets) {
                                const data: any = {
                                    ip: target.ip,
                                    port: target.port,
                                    method: target.method,
                                    enabled: target.enabled,
                                    siteId: target.siteId,
                                    hcEnabled: target.hcEnabled,
                                    hcPath: target.hcPath || null,
                                    hcMethod: target.hcMethod || null,
                                    hcInterval: target.hcInterval || null,
                                    hcTimeout: target.hcTimeout || null,
                                    hcHeaders: target.hcHeaders || null,
                                    hcScheme: target.hcScheme || null,
                                    hcHostname: target.hcHostname || null,
                                    hcPort: target.hcPort || null,
                                    hcFollowRedirects:
                                        target.hcFollowRedirects || null,
                                    hcStatus: target.hcStatus || null,
                                    hcUnhealthyInterval:
                                        target.hcUnhealthyInterval || null,
                                    hcMode: target.hcMode || null,
                                    hcTlsServerName: target.hcTlsServerName,
                                    hcHealthyThreshold:
                                        target.hcHealthyThreshold || null,
                                    hcUnhealthyThreshold:
                                        target.hcUnhealthyThreshold || null
                                };
                                await api.put(`/resource/${id}/target`, data);
                            }
                        } catch (targetError) {
                            console.error(
                                "Error creating targets:",
                                targetError
                            );
                            toast({
                                variant: "destructive",
                                title: t("targetErrorCreate"),
                                description: formatAxiosError(
                                    targetError,
                                    t("targetErrorCreateDescription")
                                )
                            });
                        }
                    }
                    setShowSnippets(true);
                    router.refresh();
                }
            }
        } catch (e) {
            console.error(t("resourceErrorCreateMessage"), e);
            toast({
                variant: "destructive",
                title: t("resourceErrorCreate"),
                description: formatAxiosError(
                    e,
                    t("resourceErrorCreateMessageDescription")
                )
            });
        } finally {
            setCreateLoading(false);
        }
    }

    // SSH strategy options
    const sshModeOptions: StrategyOption<"standard" | "native">[] = [
        {
            id: "native",
            title: t("sshServerModePangolin"),
            description: t("sshServerModeNativeDescription")
        },
        {
            id: "standard",
            title: t("sshServerModeStandard"),
            description: t("sshServerModeStandardDescription")
        }
    ];

    const authMethodOptions: StrategyOption<"passthrough" | "push">[] = [
        {
            id: "passthrough",
            title: t("sshAuthMethodManual"),
            description: t("sshAuthMethodManualDescription")
        },
        {
            id: "push",
            title: t("sshAuthMethodAutomated"),
            description: t("sshAuthMethodAutomatedDescription")
        }
    ];

    const daemonLocationOptions: StrategyOption<"site" | "remote">[] = [
        {
            id: "site",
            title: t("internalResourceAuthDaemonSite"),
            description: t("sshDaemonLocationSiteDescription")
        },
        {
            id: "remote",
            title: t("sshDaemonLocationRemote"),
            description: t("sshDaemonLocationRemoteDescription")
        }
    ];

    const typeMeta: Record<
        NewResourceType,
        { title: string; description: string }
    > = {
        http: {
            title: t("resourceTypeHttp"),
            description: t("resourceTypeHttpDescription")
        },
        inference: {
            title: t("createInternalResourceDialogModeInference"),
            description: t("resourceTypeInferenceDescription")
        },
        ssh: {
            title: t("createInternalResourceDialogModeSsh"),
            description: t("resourceTypeSshDescription")
        },
        rdp: {
            title: t("rdpTitle"),
            description: t("resourceTypeRdpDescription")
        },
        vnc: {
            title: t("vncTitle"),
            description: t("resourceTypeVncDescription")
        },
        tcp: {
            title: t("createInternalResourceDialogTcp"),
            description: t("resourceTypeTcpDescription")
        },
        udp: {
            title: t("createInternalResourceDialogUdp"),
            description: t("resourceTypeUdpDescription")
        }
    };

    const typeOptions: DescribedSelectOption<NewResourceType>[] =
        availableTypes.map((type) => ({
            value: type,
            title: typeMeta[type].title,
            description: typeMeta[type].description
        }));

    return (
        <>
            <div className="flex justify-between">
                <HeaderTitle
                    title={t("resourcePublicCreate")}
                    description={t("resourcePublicCreateDescription")}
                />
                <Button
                    variant="outline"
                    onClick={() => {
                        router.push(`/${orgId}/settings/resources`);
                    }}
                >
                    {t("resourceSeeAll")}
                </Button>
            </div>

            {!loadingPage && (
                <div>
                    {!showSnippets ? (
                        <SettingsContainer>
                            {/* General Section */}
                            <SettingsSection>
                                <SettingsSectionHeader>
                                    <SettingsSectionTitle>
                                        {t("resourceCreateGeneral")}
                                    </SettingsSectionTitle>
                                    <SettingsSectionDescription>
                                        {t("resourceCreateGeneralDescription")}
                                    </SettingsSectionDescription>
                                </SettingsSectionHeader>
                                <SettingsSectionBody>
                                    <SettingsSectionForm variant="half">
                                        <SettingsFormGrid>
                                            <SettingsFormCell span="half">
                                                <div className="grid gap-2">
                                                    <Label>
                                                        {t("type")}
                                                    </Label>
                                                    <DescribedSelect<NewResourceType>
                                                        options={typeOptions}
                                                        value={resourceType}
                                                        onChange={
                                                            setResourceType
                                                        }
                                                        searchPlaceholder={t(
                                                            "resourceTypeSearch"
                                                        )}
                                                        emptyMessage={t(
                                                            "resourceTypeNotFound"
                                                        )}
                                                        placeholder={t(
                                                            "noneSelected"
                                                        )}
                                                    />
                                                    <p className="text-muted-foreground text-sm">
                                                        {t(
                                                            "resourceTypeDescription"
                                                        )}{" "}
                                                        <LearnMoreLink
                                                            href={
                                                                PUBLIC_RESOURCE_TYPE_DOCS[
                                                                    resourceType
                                                                ]
                                                            }
                                                        />
                                                    </p>
                                                </div>
                                            </SettingsFormCell>

                                            <SettingsFormCell span="half">
                                                <Form {...baseForm}>
                                                    <form
                                                        onKeyDown={(e) => {
                                                            if (
                                                                e.key ===
                                                                "Enter"
                                                            ) {
                                                                e.preventDefault();
                                                            }
                                                        }}
                                                        id="base-resource-form"
                                                    >
                                                        <FormField
                                                            control={
                                                                baseForm.control
                                                            }
                                                            name="name"
                                                            render={({
                                                                field
                                                            }) => (
                                                                <FormItem>
                                                                    <FormLabel>
                                                                        {t(
                                                                            "name"
                                                                        )}
                                                                    </FormLabel>
                                                                    <FormControl>
                                                                        <Input
                                                                            {...field}
                                                                        />
                                                                    </FormControl>
                                                                    <FormMessage />
                                                                    <FormDescription>
                                                                        {t(
                                                                            "resourceNameDescription"
                                                                        )}
                                                                    </FormDescription>
                                                                </FormItem>
                                                            )}
                                                        />
                                                    </form>
                                                </Form>
                                            </SettingsFormCell>

                                            {isHttpResource && (
                                                <SettingsFormCell span="full">
                                                    <Form {...httpForm}>
                                                        <FormField
                                                            control={
                                                                httpForm.control
                                                            }
                                                            name="domainId"
                                                            render={() => (
                                                                <FormItem>
                                                                    <DomainPicker
                                                                        allowWildcard={
                                                                            resourceType !==
                                                                            "inference"
                                                                        }
                                                                        orgId={
                                                                            orgId as string
                                                                        }
                                                                        warnOnProvidedDomain={
                                                                            remoteExitNodes.length >=
                                                                            1
                                                                        }
                                                                        onDomainChange={(
                                                                            res
                                                                        ) => {
                                                                            if (
                                                                                !res
                                                                            )
                                                                                return;
                                                                            httpForm.setValue(
                                                                                "subdomain",
                                                                                res.subdomain,
                                                                                {
                                                                                    shouldValidate:
                                                                                        true
                                                                                }
                                                                            );
                                                                            httpForm.setValue(
                                                                                "domainId",
                                                                                res.domainId,
                                                                                {
                                                                                    shouldValidate:
                                                                                        true
                                                                                }
                                                                            );
                                                                            setWildcardBaseHost(
                                                                                res.wildcard
                                                                                    ? res.fullDomain.slice(
                                                                                          2
                                                                                      )
                                                                                    : null
                                                                            );
                                                                        }}
                                                                    />
                                                                    <FormMessage />
                                                                    <FormDescription>
                                                                        {t(
                                                                            "resourceDomainDescription"
                                                                        )}
                                                                    </FormDescription>
                                                                </FormItem>
                                                            )}
                                                        />
                                                        {resourceType ===
                                                            "http" &&
                                                            wildcardBaseHost && (
                                                                <FormField
                                                                    control={
                                                                        httpForm.control
                                                                    }
                                                                    name="matchBaseDomain"
                                                                    render={({
                                                                        field
                                                                    }) => (
                                                                        <FormItem className="mt-4">
                                                                            <FormControl>
                                                                                <SwitchInput
                                                                                    id="match-base-domain"
                                                                                    checked={
                                                                                        field.value ??
                                                                                        false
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
                                                            )}
                                                    </Form>
                                                </SettingsFormCell>
                                            )}

                                            {!isHttpResource && (
                                                <SettingsFormCell span="half">
                                                    <Form {...tcpUdpForm}>
                                                        <form
                                                            onKeyDown={(e) => {
                                                                if (
                                                                    e.key ===
                                                                    "Enter"
                                                                ) {
                                                                    e.preventDefault();
                                                                }
                                                            }}
                                                            id="tcp-udp-settings-form"
                                                        >
                                                            <FormField
                                                                control={
                                                                    tcpUdpForm.control
                                                                }
                                                                name="proxyPort"
                                                                render={({
                                                                    field
                                                                }) => (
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
                                                                                    field.value ??
                                                                                    ""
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
                                                                                "resourcePortDescription"
                                                                            )}
                                                                        </FormDescription>
                                                                    </FormItem>
                                                                )}
                                                            />
                                                        </form>
                                                    </Form>
                                                </SettingsFormCell>
                                            )}
                                        </SettingsFormGrid>
                                    </SettingsSectionForm>
                                </SettingsSectionBody>
                            </SettingsSection>

                            {/* SSH Server Section */}
                            {resourceType === "ssh" && (
                                <SettingsSection>
                                    <SettingsSectionHeader>
                                        <SettingsSectionTitle>
                                            {t("sshServer")}
                                        </SettingsSectionTitle>
                                        <SettingsSectionDescription>
                                            {t("sshServerDescription")}
                                        </SettingsSectionDescription>
                                    </SettingsSectionHeader>
           
                                    <SettingsSectionBody>
                                        <SettingsSectionForm variant="half">
                                            <SettingsFormGrid>
                                                <SettingsFormCell span="full">
                                                    <div className="space-y-2">
                                                        <SshSettingLabel
                                                            label={t(
                                                                "sshServerMode"
                                                            )}
                                                            anchor="mode"
                                                        />
                                                        <StrategySelect<
                                                            "standard" | "native"
                                                        >
                                                            value={sshServerMode}
                                                            options={
                                                                sshModeOptions
                                                            }
                                                            onChange={
                                                                setSshServerMode
                                                            }
                                                            cols={2}
                                                        />
                                                    </div>
                                                </SettingsFormCell>

                                                <SettingsFormCell span="full">
                                                    <div className="space-y-2">
                                                        <SshSettingLabel
                                                            label={t(
                                                                "sshAuthenticationMethod"
                                                            )}
                                                            anchor="authentication-method"
                                                        />
                                                        <StrategySelect<
                                                            "passthrough" | "push"
                                                        >
                                                            value={pamMode}
                                                            options={
                                                                authMethodOptions
                                                            }
                                                            onChange={setPamMode}
                                                            cols={2}
                                                        />
                                                    </div>
                                                </SettingsFormCell>

                                                {showDaemonLocation && (
                                                    <SettingsFormCell span="full">
                                                        <div className="space-y-2">
                                                            <SshSettingLabel
                                                                label={t(
                                                                    "sshAuthDaemonLocation"
                                                                )}
                                                                anchor="auth-daemon-location"
                                                            />
                                                            <StrategySelect<
                                                                "site" | "remote"
                                                            >
                                                                value={
                                                                    standardDaemonLocation
                                                                }
                                                                options={
                                                                    daemonLocationOptions
                                                                }
                                                                onChange={
                                                                    setStandardDaemonLocation
                                                                }
                                                                cols={2}
                                                            />
                                                            <p className="text-sm text-muted-foreground">
                                                                {t(
                                                                    "sshDaemonDisclaimer"
                                                                )}
                                                            </p>
                                                        </div>
                                                    </SettingsFormCell>
                                                )}

                                                {showDaemonPort && (
                                                    <SettingsFormCell span="half">
                                                        <Form
                                                            {...sshDaemonPortForm}
                                                        >
                                                            <FormField
                                                                control={
                                                                    sshDaemonPortForm.control
                                                                }
                                                                name="authDaemonPort"
                                                                render={({
                                                                    field
                                                                }) => (
                                                                    <FormItem>
                                                                        <div className="flex items-center gap-2">
                                                                            <FormLabel>
                                                                                {t(
                                                                                    "sshDaemonPort"
                                                                                )}
                                                                            </FormLabel>
                                                                            <SshDocsLink anchor="daemon-port" />
                                                                        </div>
                                                                        <FormControl>
                                                                            <Input
                                                                                type="number"
                                                                                min={
                                                                                    1
                                                                                }
                                                                                max={
                                                                                    65535
                                                                                }
                                                                                {...field}
                                                                            />
                                                                        </FormControl>
                                                                        <FormMessage />
                                                                    </FormItem>
                                                                )}
                                                            />
                                                        </Form>
                                                    </SettingsFormCell>
                                                )}

                                                <SettingsFormCell span="full">
                                                    <SettingsSubsectionHeader>
                                                        <SettingsSubsectionTitle>
                                                            {t(
                                                                "sshServerDestination"
                                                            )}
                                                        </SettingsSubsectionTitle>
                                                        <SettingsSubsectionDescription>
                                                            {t(
                                                                "sshServerDestinationDescription"
                                                            )}
                                                        </SettingsSubsectionDescription>
                                                    </SettingsSubsectionHeader>
                                                </SettingsFormCell>

                                                {isNative ? (
                                                    <SettingsFormCell span="half">
                                                        <div className="grid gap-2">
                                                            <Label>{t("sites")}</Label>
                                                            <Popover
                                                                open={
                                                                    nativeSiteOpen
                                                                }
                                                                onOpenChange={
                                                                    setNativeSiteOpen
                                                                }
                                                            >
                                                                <PopoverTrigger
                                                                    asChild
                                                                >
                                                                    <Button
                                                                        variant="outline"
                                                                        role="combobox"
                                                                        className="w-full justify-between font-normal"
                                                                    >
                                                                        <span className="truncate">
                                                                            {nativeSelectedSite?.name ??
                                                                                t(
                                                                                    "siteSelect"
                                                                                )}
                                                                        </span>
                                                                        <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                                                                    </Button>
                                                                </PopoverTrigger>
                                                                <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0">
                                                                    <SitesSelector
                                                                        filterTypes={["newt"]}
                                                                        orgId={
                                                                            orgId as string
                                                                        }
                                                                        selectedSite={
                                                                            nativeSelectedSite
                                                                        }
                                                                        onSelectSite={(
                                                                            site
                                                                        ) => {
                                                                            setNativeSelectedSite(
                                                                                site
                                                                            );
                                                                            setNativeSiteOpen(
                                                                                false
                                                                            );
                                                                        }}
                                                                    />
                                                                </PopoverContent>
                                                            </Popover>
                                                        </div>
                                                    </SettingsFormCell>
                                                ) : standardDaemonLocation !==
                                                      "site" ||
                                                  pamMode ===
                                                      "passthrough" ? (
                                                    <SettingsFormCell span="full">
                                                        <Form {...bgTargetForm}>
                                                            <BrowserGatewayTargetForm
                                                                control={
                                                                    bgTargetForm.control
                                                                }
                                                                orgId={
                                                                    orgId as string
                                                                }
                                                                multiSite={true}
                                                                sitesField="selectedSites"
                                                                destinationField="destination"
                                                                destinationPortField="destinationPort"
                                                                learnMoreHref="/manage/resources/public/ssh#site-and-host-configuration"
                                                                defaultPort={22}
                                                            />
                                                        </Form>
                                                    </SettingsFormCell>
                                                ) : (
                                                    <SettingsFormCell span="full">
                                                        <Form {...bgTargetForm}>
                                                            <BrowserGatewayTargetForm
                                                                control={
                                                                    bgTargetForm.control
                                                                }
                                                                orgId={
                                                                    orgId as string
                                                                }
                                                                multiSite={
                                                                    false
                                                                }
                                                                siteField="selectedSite"
                                                                destinationField="destination"
                                                                destinationPortField="destinationPort"
                                                                learnMoreHref="/manage/resources/public/ssh#site-and-host-configuration"
                                                                defaultPort={22}
                                                            />
                                                        </Form>
                                                    </SettingsFormCell>
                                                )}
                                            </SettingsFormGrid>
                                        </SettingsSectionForm>
                                    </SettingsSectionBody>
                                </SettingsSection>
                            )}

                            {/* RDP Server Section */}
                            {resourceType === "rdp" && (
                                <SettingsSection>
                                    <SettingsSectionHeader>
                                        <SettingsSectionTitle>
                                            {t("rdpServer")}
                                        </SettingsSectionTitle>
                                        <SettingsSectionDescription>
                                            {t("rdpServerDescription")}
                                        </SettingsSectionDescription>
                                    </SettingsSectionHeader>
                                    <SettingsSectionBody>
                                        <SettingsSectionForm variant="half">
                                            <Form {...bgTargetForm}>
                                                <BrowserGatewayTargetForm
                                                    control={bgTargetForm.control}
                                                    orgId={orgId as string}
                                                    multiSite={true}
                                                    sitesField="selectedSites"
                                                    destinationField="destination"
                                                    destinationPortField="destinationPort"
                                                    learnMoreHref="/manage/resources/public/rdp#site-and-host-configuration"
                                                    defaultPort={3389}
                                                />
                                            </Form>
                                        </SettingsSectionForm>
                                    </SettingsSectionBody>
                                </SettingsSection>
                            )}

                            {resourceType === "rdp" && (
                                <SettingsSection>
                                    <SettingsSectionHeader>
                                        <SettingsSectionTitle>
                                            {t("rdpEntraSettings")}
                                        </SettingsSectionTitle>
                                        <SettingsSectionDescription>
                                            {t("rdpEntraSettingsDescription")}
                                        </SettingsSectionDescription>
                                    </SettingsSectionHeader>
                                    <SettingsSectionBody>
                                        <SettingsSectionForm variant="half">
                                            <Form {...rdpEntraDeviceForm}>
                                                <FormField
                                                    control={
                                                        rdpEntraDeviceForm.control
                                                    }
                                                    name="rdpEntraDeviceId"
                                                    render={({ field }) => (
                                                        <FormItem>
                                                            <FormLabel>
                                                                {t(
                                                                    "rdpEntraDeviceId"
                                                                )}
                                                            </FormLabel>
                                                            <FormControl>
                                                                <Input
                                                                    autoComplete="off"
                                                                    {...field}
                                                                />
                                                            </FormControl>
                                                            <FormDescription>
                                                                {t(
                                                                    "rdpEntraDeviceIdDescription"
                                                                )}
                                                            </FormDescription>
                                                            <FormMessage />
                                                        </FormItem>
                                                    )}
                                                />
                                            </Form>
                                        </SettingsSectionForm>
                                    </SettingsSectionBody>
                                </SettingsSection>
                            )}

                            {/* VNC Server Section */}
                            {resourceType === "vnc" && (
                                <SettingsSection>
                                    <SettingsSectionHeader>
                                        <SettingsSectionTitle>
                                            {t("vncServer")}
                                        </SettingsSectionTitle>
                                        <SettingsSectionDescription>
                                            {t("vncServerDescription")}
                                        </SettingsSectionDescription>
                                    </SettingsSectionHeader>
                                    
                                    <SettingsSectionBody>
                                        <SettingsSectionForm variant="half">
                                            <Form {...bgTargetForm}>
                                                <BrowserGatewayTargetForm
                                                    control={bgTargetForm.control}
                                                    orgId={orgId as string}
                                                    multiSite={true}
                                                    sitesField="selectedSites"
                                                    destinationField="destination"
                                                    destinationPortField="destinationPort"
                                                    learnMoreHref="/manage/resources/public/vnc#site-and-host-configuration"
                                                    defaultPort={5900}
                                                />
                                            </Form>
                                        </SettingsSectionForm>
                                    </SettingsSectionBody>
                                </SettingsSection>
                            )}

                            {/* Targets Section (HTTP / TCP / UDP) */}
                            {(resourceType === "http" ||
                                resourceType === "tcp" ||
                                resourceType === "udp") && (
                                <ProxyResourceTargetsForm
                                    orgId={orgId!.toString()}
                                    isHttp={resourceType === "http"}
                                    onChange={setTargets}
                                />
                            )}

                            {resourceType === "inference" && (
                                <SettingsSection>
                                    <SettingsSectionHeader>
                                        <SettingsSectionTitle>
                                            {t("aiResourceProviders")}
                                        </SettingsSectionTitle>
                                        <SettingsSectionDescription>
                                            {t(
                                                "aiResourceProvidersDescription"
                                            )}
                                        </SettingsSectionDescription>
                                    </SettingsSectionHeader>
                                    <SettingsSectionBody>
                                        <SettingsSectionForm variant="half">
                                            <SettingsFormGrid>
                                                <SettingsFormCell span="full">
                                                    <div className="space-y-2">
                                                        <Label>
                                                            {t(
                                                                "aiResourceProviders"
                                                            )}
                                                        </Label>
                                                        <AiProvidersSelector
                                                            orgId={
                                                                orgId as string
                                                            }
                                                            selectedProviders={
                                                                selectedProviders
                                                            }
                                                            onSelectProviders={(
                                                                providers
                                                            ) => {
                                                                setSelectedProviders(
                                                                    providers
                                                                );
                                                            }}
                                                        />
                                                    </div>
                                                </SettingsFormCell>
                                                <SettingsFormCell span="full">
                                                    <SwitchInput
                                                        id="create-resource-allow-ai-translation"
                                                        label={t(
                                                            "aiResourceAllowTranslation"
                                                        )}
                                                        description={t(
                                                            "aiResourceAllowTranslationDescription"
                                                        )}
                                                        checked={
                                                            allowAiTranslation
                                                        }
                                                        onCheckedChange={
                                                            setAllowAiTranslation
                                                        }
                                                    />
                                                </SettingsFormCell>
                                            </SettingsFormGrid>
                                        </SettingsSectionForm>
                                    </SettingsSectionBody>
                                </SettingsSection>
                            )}

                            <div className="flex justify-end space-x-2 mt-8">
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() =>
                                        router.push(
                                            `/${orgId}/settings/resources`
                                        )
                                    }
                                >
                                    {t("cancel")}
                                </Button>
                                <Button
                                    type="button"
                                    onClick={async () => {
                                        const baseValid =
                                            await baseForm.trigger();
                                        const domainValid = isHttpResource
                                            ? await httpForm.trigger()
                                            : true;
                                        const tcpValid = !isHttpResource
                                            ? await tcpUdpForm.trigger()
                                            : true;

                                        if (
                                            resourceType === "ssh" &&
                                            !isNative
                                        ) {
                                            bgTargetForm.setValue(
                                                "authDaemonPort",
                                                sshDaemonPortForm.getValues()
                                                    .authDaemonPort
                                            );
                                        }

                                        const bgValid =
                                            resourceType === "rdp" ||
                                            resourceType === "vnc" ||
                                            (resourceType === "ssh" &&
                                                !isNative)
                                                ? await bgTargetForm.trigger()
                                                : true;

                                        const rdpEntraValid =
                                            resourceType === "rdp"
                                                ? await rdpEntraDeviceForm.trigger()
                                                : true;

                                        if (
                                            baseValid &&
                                            domainValid &&
                                            tcpValid &&
                                            bgValid &&
                                            rdpEntraValid
                                        ) {
                                            onSubmit();
                                        }
                                    }}
                                    loading={createLoading}
                                    disabled={
                                        !areAllTargetsValid() ||
                                        createLoading
                                    }
                                >
                                    {t("resourceCreate")}
                                </Button>
                            </div>
                        </SettingsContainer>
                    ) : (
                        <SettingsContainer>
                            <SettingsSection>
                                <SettingsSectionHeader>
                                    <SettingsSectionTitle>
                                        {t("resourceConfig")}
                                    </SettingsSectionTitle>
                                    <SettingsSectionDescription>
                                        {t("resourceConfigDescription")}{" "}
                                        <LearnMoreLink href="/manage/resources/public/raw-resources" />
                                    </SettingsSectionDescription>
                                </SettingsSectionHeader>
                                <SettingsSectionBody>
                                    <SettingsSectionForm variant="half">
                                        <SettingsFormGrid>
                                        <SettingsFormCell span="full">
                                            <SettingsSubsectionHeader>
                                                <SettingsSubsectionTitle>
                                                    {t("resourceAddEntrypoints")}
                                                </SettingsSubsectionTitle>
                                                <SettingsSubsectionDescription>
                                                    {t(
                                                        "resourceAddEntrypointsEditFile"
                                                    )}
                                                </SettingsSubsectionDescription>
                                            </SettingsSubsectionHeader>
                                        </SettingsFormCell>
                                        <SettingsFormCell span="full">
                                            <CopyTextBox
                                                text={`entryPoints:
  ${tcpUdpForm.getValues("protocol")}-${tcpUdpForm.getValues("proxyPort")}:
    address: ":${tcpUdpForm.getValues("proxyPort")}/${tcpUdpForm.getValues("protocol")}"`}
                                                wrapText={false}
                                            />
                                        </SettingsFormCell>

                                        <SettingsFormCell span="full">
                                            <SettingsSubsectionHeader>
                                                <SettingsSubsectionTitle>
                                                    {t("resourceExposePorts")}
                                                </SettingsSubsectionTitle>
                                                <SettingsSubsectionDescription>
                                                    {t(
                                                        "resourceExposePortsEditFile"
                                                    )}
                                                </SettingsSubsectionDescription>
                                            </SettingsSubsectionHeader>
                                        </SettingsFormCell>
                                        <SettingsFormCell span="full">
                                            <CopyTextBox
                                                text={`ports:
  - ${tcpUdpForm.getValues("proxyPort")}:${tcpUdpForm.getValues("proxyPort")}${tcpUdpForm.getValues("protocol") === "tcp" ? "" : "/" + tcpUdpForm.getValues("protocol")}`}
                                                wrapText={false}
                                            />
                                        </SettingsFormCell>
                                    </SettingsFormGrid>
                                    </SettingsSectionForm>
                                </SettingsSectionBody>
                            </SettingsSection>

                            <div className="flex justify-end space-x-2 mt-8">
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() =>
                                        router.push(
                                            `/${orgId}/settings/resources`
                                        )
                                    }
                                >
                                    {t("resourceBack")}
                                </Button>
                                <Button
                                    type="button"
                                    onClick={() =>
                                        router.push(
                                            `/${orgId}/settings/resources/public/${niceId}`
                                        )
                                    }
                                >
                                    {t("resourceGoTo")}
                                </Button>
                            </div>
                        </SettingsContainer>
                    )}
                </div>
            )}
        </>
    );
}
