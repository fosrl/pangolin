"use client";

import {
    SettingsContainer,
    SettingsFormCell,
    SettingsFormGrid,
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionForm,
    SettingsSectionHeader,
    SettingsSectionTitle
} from "@app/components/Settings";
import { StrategySelect } from "@app/components/StrategySelect";
import {
    Form,
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage
} from "@app/components/ui/form";
import HeaderTitle from "@app/components/SettingsSectionTitle";
import { z } from "zod";
import { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Input } from "@app/components/ui/input";
import {
    ChevronDown,
    ChevronUp,
    InfoIcon,
    Terminal,
    TriangleAlert
} from "lucide-react";
import { Button } from "@app/components/ui/button";
import CopyTextBox from "@app/components/CopyTextBox";
import CopyToClipboard from "@app/components/CopyToClipboard";
import {
    InfoSection,
    InfoSectionContent,
    InfoSections,
    InfoSectionTitle
} from "@app/components/InfoSection";
import { Alert, AlertDescription, AlertTitle } from "@app/components/ui/alert";
import { generateKeypair } from "../[niceId]/wireguardConfig";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { generateWireGuardConfig } from "@app/lib/wireguard";
import { useEnvContext } from "@app/hooks/useEnvContext";
import {
    CreateSiteBody,
    CreateSiteResponse,
    PickSiteDefaultsResponse
} from "@server/routers/site";
import { ListRemoteExitNodesResponse } from "@server/routers/remoteExitNode/types";
import { toast } from "@app/hooks/useToast";
import { AxiosResponse } from "axios";
import { useParams, useRouter } from "next/navigation";
import { QRCodeCanvas } from "qrcode.react";

import { useTranslations } from "next-intl";
import { build } from "@server/build";
import { NewtSiteInstallCommands } from "@app/components/newt-install-commands";
import { useQuery } from "@tanstack/react-query";
import { productUpdatesQueries } from "@app/lib/queries";

type SiteType = "newt" | "wireguard" | "local";

interface TunnelTypeOption {
    id: SiteType;
    title: string;
    description: string;
    disabled?: boolean;
}

interface RemoteExitNodeOption {
    id: string;
    title: string;
    description: string;
    disabled?: boolean;
}

type CommandItem = string | { title: string; command: string };

type Commands = {
    unix: Record<string, CommandItem[]>;
    windows: Record<string, CommandItem[]>;
    docker: Record<string, CommandItem[]>;
    kubernetes: Record<string, CommandItem[]>;
    podman: Record<string, CommandItem[]>;
    nixos: Record<string, CommandItem[]>;
};

const platforms = [
    "unix",
    "docker",
    "kubernetes",
    "podman",
    "windows",
    "nixos"
] as const;

type Platform = (typeof platforms)[number];

type LimitedSiteWarningProps = {
    title: string;
    intro: string;
    extraUnsupported?: string[];
    footer?: string;
};

function LimitedSiteWarning({
    title,
    intro,
    extraUnsupported = [],
    footer
}: LimitedSiteWarningProps) {
    const t = useTranslations();

    const unsupported = [
        ...extraUnsupported,
        t("siteLimitedUnsupportedProtocols"),
        t("siteLimitedUnsupportedPrivateResources"),
        t("siteLimitedUnsupportedClients"),
        t("siteLimitedUnsupportedHealthChecks"),
        t("siteLimitedUnsupportedDockerSocket"),
        t("siteLimitedUnsupportedMore")
    ];

    return (
        <Alert variant="warning" className="mt-4">
            <TriangleAlert className="h-4 w-4" />
            <AlertTitle className="font-semibold">{title}</AlertTitle>
            <AlertDescription>
                <div className="space-y-3">
                    <p>{intro}</p>
                    <div>
                        <p className="font-medium">
                            {t("siteLimitedSupportedTitle")}
                        </p>
                        <p>{t("siteLimitedSupportedList")}</p>
                    </div>
                    <div>
                        <p className="font-medium">
                            {t("siteLimitedUnsupportedTitle")}
                        </p>
                        <ul className="list-disc pl-5">
                            {unsupported.map((item) => (
                                <li key={item}>{item}</li>
                            ))}
                        </ul>
                    </div>
                    {footer && <p>{footer}</p>}
                </div>
            </AlertDescription>
        </Alert>
    );
}

export default function Page() {
    const { env } = useEnvContext();
    const api = createApiClient({ env });
    const { orgId } = useParams();
    const router = useRouter();
    const t = useTranslations();

    const createSiteFormSchema = z
        .object({
            name: z
                .string()
                .min(2, { message: t("nameMin", { len: 2 }) })
                .max(30, {
                    message: t("nameMax", { len: 30 })
                }),
            method: z.enum(["newt", "wireguard", "local"]),
            copied: z.boolean(),
            clientAddress: z.string().optional(),
            acceptClients: z.boolean(),
            exitNodeId: z.number().optional()
        })
        .refine(
            (data) => {
                if (data.method !== "local") {
                    // return data.copied;
                    return true;
                }
                // For local sites, require exitNodeId
                return build == "saas" ? data.exitNodeId !== undefined : true;
            },
            {
                message: t("sitesConfirmCopy"),
                path: ["copied"]
            }
        )
        .refine(
            (data) => {
                if (data.method === "local" && build == "saas") {
                    return data.exitNodeId !== undefined;
                }
                return true;
            },
            {
                message: t("remoteExitNodeRequired"),
                path: ["exitNodeId"]
            }
        );

    type CreateSiteFormValues = z.infer<typeof createSiteFormSchema>;

    const [tunnelTypes, setTunnelTypes] = useState<
        ReadonlyArray<TunnelTypeOption>
    >([
        {
            id: "newt",
            title: t("siteNewtTunnel"),
            description: t("siteNewtTunnelDescription"),
            disabled: true
        },
        ...(env.flags.disableBasicWireguardSites || build == "saas"
            ? []
            : [
                  {
                      id: "wireguard" as SiteType,
                      title: t("siteWg"),
                      description: t("siteWgDescription"),
                      disabled: true
                  }
              ]),
        ...(env.flags.disableLocalSites
            ? []
            : [
                  {
                      id: "local" as SiteType,
                      title: t("siteLocal"),
                      description:
                          build == "saas"
                              ? t("siteLocalDescriptionSaas")
                              : t("siteLocalDescription")
                  }
              ])
    ]);

    const [loadingPage, setLoadingPage] = useState(true);

    const [newtId, setNewtId] = useState("");
    const [newtSecret, setNewtSecret] = useState("");
    const [newtEndpoint, setNewtEndpoint] = useState("");
    const [clientAddress, setClientAddress] = useState("");
    const [publicKey, setPublicKey] = useState("");
    const [privateKey, setPrivateKey] = useState("");
    const [wgConfig, setWgConfig] = useState("");

    const [createLoading, setCreateLoading] = useState(false);
    const [showAdvancedSettings, setShowAdvancedSettings] = useState(false);

    const { data: latestVersions } = useQuery(
        productUpdatesQueries.latestVersion(true)
    );
    const newtVersion = latestVersions?.data?.newt?.latestVersion ?? "latest";

    const [siteDefaults, setSiteDefaults] =
        useState<PickSiteDefaultsResponse | null>(null);

    const [remoteExitNodeOptions, setRemoteExitNodeOptions] = useState<
        ReadonlyArray<RemoteExitNodeOption>
    >([]);
    const [selectedExitNodeId, setSelectedExitNodeId] = useState<
        string | undefined
    >();

    const form = useForm({
        resolver: zodResolver(createSiteFormSchema),
        defaultValues: {
            name: "",
            copied: false,
            method: "newt",
            clientAddress: "",
            acceptClients: true,
            exitNodeId: undefined
        }
    });

    const selectedMethod = useWatch({
        control: form.control,
        name: "method"
    });

    async function onSubmit(data: CreateSiteFormValues) {
        setCreateLoading(true);

        let payload: CreateSiteBody = {
            name: data.name,
            type: data.method
        };

        if (data.method == "wireguard") {
            if (!siteDefaults || !wgConfig) {
                toast({
                    variant: "destructive",
                    title: t("siteErrorCreate"),
                    description: t("siteErrorCreateKeyPair")
                });
                setCreateLoading(false);
                return;
            }

            payload = {
                ...payload,
                subnet: siteDefaults.subnet,
                exitNodeId: siteDefaults.exitNodeId,
                pubKey: publicKey
            };
        }
        if (data.method === "newt") {
            if (!siteDefaults) {
                toast({
                    variant: "destructive",
                    title: t("siteErrorCreate"),
                    description: t("siteErrorCreateDefaults")
                });
                setCreateLoading(false);
                return;
            }

            payload = {
                ...payload,
                subnet: siteDefaults.subnet,
                exitNodeId: siteDefaults.exitNodeId,
                secret: siteDefaults.newtSecret,
                newtId: siteDefaults.newtId,
                address: clientAddress
            };
        }
        if (data.method === "local" && build == "saas") {
            if (!data.exitNodeId) {
                toast({
                    variant: "destructive",
                    title: t("siteErrorCreate"),
                    description: t("remoteExitNodeRequired")
                });
                setCreateLoading(false);
                return;
            }

            payload = {
                ...payload,
                exitNodeId: data.exitNodeId
            };
        }

        const res = await api
            .put<AxiosResponse<CreateSiteResponse>>(
                `/org/${orgId}/site/`,
                payload
            )
            .catch((e) => {
                toast({
                    variant: "destructive",
                    title: t("siteErrorCreate"),
                    description: formatAxiosError(e)
                });
            });

        if (res && res.status === 201) {
            const data = res.data.data;

            router.push(`/${orgId}/settings/sites/${data.niceId}`);
        }

        setCreateLoading(false);
    }

    useEffect(() => {
        const load = async () => {
            setLoadingPage(true);

            const generatedKeypair = generateKeypair();

            const privateKey = generatedKeypair.privateKey;
            const publicKey = generatedKeypair.publicKey;

            setPrivateKey(privateKey);
            setPublicKey(publicKey);

            await api
                .get(`/org/${orgId}/pick-site-defaults`)
                .catch((e) => {
                    // update the default value of the form to be local method only if local sites are not disabled
                    if (!env.flags.disableLocalSites) {
                        form.setValue("method", "local");
                    }
                })
                .then((res) => {
                    if (res && res.status === 200) {
                        const data = res.data.data;

                        setSiteDefaults(data);

                        const newtId = data.newtId;
                        const newtSecret = data.newtSecret;
                        const newtEndpoint = data.endpoint;
                        const clientAddress = data.clientAddress;

                        setNewtId(newtId);
                        setNewtSecret(newtSecret);
                        setNewtEndpoint(newtEndpoint);
                        setClientAddress(clientAddress);

                        const wgConfig = generateWireGuardConfig(
                            privateKey,
                            data.publicKey,
                            data.subnet,
                            data.address,
                            data.endpoint,
                            data.listenPort
                        );
                        setWgConfig(wgConfig);

                        setTunnelTypes((prev: any) => {
                            return prev.map((item: any) => {
                                return { ...item, disabled: false };
                            });
                        });
                    }
                });

            if (build === "saas") {
                // Fetch remote exit nodes for local sites
                try {
                    const remoteExitNodesRes = await api.get<
                        AxiosResponse<ListRemoteExitNodesResponse>
                    >(`/org/${orgId}/remote-exit-nodes`);

                    if (
                        remoteExitNodesRes &&
                        remoteExitNodesRes.status === 200
                    ) {
                        const exitNodes =
                            remoteExitNodesRes.data.data.remoteExitNodes;

                        // Convert to options for StrategySelect
                        const exitNodeOptions: RemoteExitNodeOption[] =
                            exitNodes
                                .filter((node) => node.exitNodeId !== null)
                                .map((node) => ({
                                    id: node.exitNodeId!.toString(),
                                    title: node.name,
                                    description: `${node.address?.split("/")[0] || "N/A"} - ${node.endpoint || "N/A"}`
                                }));

                        setRemoteExitNodeOptions(exitNodeOptions);

                        if (exitNodeOptions.length === 0) {
                            // No remote exit nodes available - remove local option and default to newt
                            setTunnelTypes((prev: any) =>
                                prev.filter((item: any) => item.id !== "local")
                            );
                            form.setValue("method", "newt");
                        }
                    }
                } catch (error) {
                    console.error("Failed to fetch remote exit nodes:", error);
                    // If fetch fails, no remote exit nodes available - remove local option and default to newt
                    setTunnelTypes((prev: any) =>
                        prev.filter((item: any) => item.id !== "local")
                    );
                    form.setValue("method", "newt");
                }
            }

            setLoadingPage(false);
        };

        load();
    }, []);

    // Sync form exitNodeId value with local state
    useEffect(() => {
        if (build !== "saas") {
            // dont update the form
            return;
        }
        form.setValue(
            "exitNodeId",
            selectedExitNodeId ? parseInt(selectedExitNodeId) : undefined
        );
    }, [selectedExitNodeId, form]);

    return (
        <>
            <div className="flex justify-between">
                <HeaderTitle
                    title={t("siteCreate")}
                    description={t("siteCreateDescription2")}
                />
                <Button
                    variant="outline"
                    onClick={() => {
                        router.push(`/${orgId}/settings/sites`);
                    }}
                >
                    {t("siteSeeAll")}
                </Button>
            </div>

            {!loadingPage && (
                <div>
                    <SettingsContainer>
                        <SettingsSection>
                            <SettingsSectionHeader>
                                <SettingsSectionTitle>
                                    {t("siteInfo")}
                                </SettingsSectionTitle>
                            </SettingsSectionHeader>
                            <SettingsSectionBody>
                                {tunnelTypes.length > 1 && (
                                    <>
                                        <div className="mb-2">
                                            <span className="text-sm font-medium">
                                                {t("type")}
                                            </span>
                                        </div>
                                        <StrategySelect
                                            options={tunnelTypes}
                                            defaultValue={form.getValues(
                                                "method"
                                            )}
                                            onChange={(value) => {
                                                form.setValue("method", value);
                                            }}
                                            cols={3}
                                        />
                                        {selectedMethod === "wireguard" && (
                                            <LimitedSiteWarning
                                                title={t(
                                                    "siteWgLimitedFeaturesTitle"
                                                )}
                                                intro={t(
                                                    "siteWgLimitedFeaturesDescription"
                                                )}
                                                extraUnsupported={[
                                                    t(
                                                        "siteWgUnsupportedLanTargets"
                                                    )
                                                ]}
                                                footer={t(
                                                    "siteWgLimitedFeaturesFooter"
                                                )}
                                            />
                                        )}
                                        {selectedMethod === "local" && (
                                            <LimitedSiteWarning
                                                title={t(
                                                    "siteLocalLimitedFeaturesTitle"
                                                )}
                                                intro={
                                                    build == "saas"
                                                        ? t(
                                                              "siteLocalLimitedFeaturesDescriptionSaas"
                                                          )
                                                        : t(
                                                              "siteLocalLimitedFeaturesDescription"
                                                          )
                                                }
                                            />
                                        )}
                                    </>
                                )}
                                <SettingsSectionForm variant="half">
                                    <Form {...form}>
                                        <form
                                            onKeyDown={(e) => {
                                                if (e.key === "Enter") {
                                                    e.preventDefault(); // block default enter refresh
                                                }
                                            }}
                                            id="create-site-form"
                                        >
                                            <SettingsFormGrid>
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
                                                                        autoComplete="off"
                                                                        {...field}
                                                                    />
                                                                </FormControl>
                                                                <FormMessage />
                                                                <FormDescription>
                                                                    {t(
                                                                        "siteNameDescription"
                                                                    )}
                                                                </FormDescription>
                                                            </FormItem>
                                                        )}
                                                    />
                                                </SettingsFormCell>
                                                {form.watch("method") ===
                                                    "newt" && (
                                                    <>
                                                        <SettingsFormCell span="full">
                                                            <Button
                                                                type="button"
                                                                variant="ghost"
                                                                size="sm"
                                                                onClick={() =>
                                                                    setShowAdvancedSettings(
                                                                        !showAdvancedSettings
                                                                    )
                                                                }
                                                                className="mt-2 flex items-center gap-2 -ml-3"
                                                            >
                                                                {showAdvancedSettings ? (
                                                                    <ChevronUp className="h-4 w-4" />
                                                                ) : (
                                                                    <ChevronDown className="h-4 w-4" />
                                                                )}
                                                                {t(
                                                                    "advancedSettings"
                                                                )}
                                                            </Button>
                                                        </SettingsFormCell>
                                                        {showAdvancedSettings && (
                                                            <SettingsFormCell span="half">
                                                                <FormField
                                                                    control={
                                                                        form.control
                                                                    }
                                                                    name="clientAddress"
                                                                    render={({
                                                                        field
                                                                    }) => (
                                                                        <FormItem>
                                                                            <FormLabel>
                                                                                {t(
                                                                                    "siteAddress"
                                                                                )}
                                                                            </FormLabel>
                                                                            <FormControl>
                                                                                <Input
                                                                                    autoComplete="off"
                                                                                    value={
                                                                                        clientAddress
                                                                                    }
                                                                                    onChange={(
                                                                                        e
                                                                                    ) => {
                                                                                        setClientAddress(
                                                                                            e
                                                                                                .target
                                                                                                .value
                                                                                        );
                                                                                        field.onChange(
                                                                                            e
                                                                                                .target
                                                                                                .value
                                                                                        );
                                                                                    }}
                                                                                />
                                                                            </FormControl>
                                                                            <FormMessage />
                                                                            <FormDescription>
                                                                                {t(
                                                                                    "siteAddressDescription"
                                                                                )}
                                                                            </FormDescription>
                                                                        </FormItem>
                                                                    )}
                                                                />
                                                            </SettingsFormCell>
                                                        )}
                                                    </>
                                                )}
                                            </SettingsFormGrid>
                                        </form>
                                    </Form>
                                </SettingsSectionForm>
                            </SettingsSectionBody>
                        </SettingsSection>

                        {form.watch("method") === "newt" && (
                            <>
                                <SettingsSection>
                                    <SettingsSectionHeader>
                                        <SettingsSectionTitle>
                                            {t("siteNewtCredentials")}
                                        </SettingsSectionTitle>
                                        <SettingsSectionDescription>
                                            {t(
                                                "siteNewtCredentialsDescription"
                                            )}
                                        </SettingsSectionDescription>
                                    </SettingsSectionHeader>
                                    <SettingsSectionBody>
                                        <InfoSections cols={3} size="sm">
                                            <InfoSection>
                                                <InfoSectionTitle>
                                                    {t("newtEndpoint")}
                                                </InfoSectionTitle>
                                                <InfoSectionContent>
                                                    <CopyToClipboard
                                                        text={
                                                            env.app.dashboardUrl
                                                        }
                                                    />
                                                </InfoSectionContent>
                                            </InfoSection>
                                            <InfoSection>
                                                <InfoSectionTitle>
                                                    {t("newtId")}
                                                </InfoSectionTitle>
                                                <InfoSectionContent>
                                                    <CopyToClipboard
                                                        text={newtId}
                                                    />
                                                </InfoSectionContent>
                                            </InfoSection>
                                            <InfoSection>
                                                <InfoSectionTitle>
                                                    {t("newtSecretKey")}
                                                </InfoSectionTitle>
                                                <InfoSectionContent>
                                                    <CopyToClipboard
                                                        text={newtSecret}
                                                    />
                                                </InfoSectionContent>
                                            </InfoSection>
                                        </InfoSections>
                                    </SettingsSectionBody>
                                </SettingsSection>

                                <NewtSiteInstallCommands
                                    id={newtId}
                                    secret={newtSecret}
                                    endpoint={env.app.dashboardUrl}
                                />
                            </>
                        )}

                        {form.watch("method") === "wireguard" && (
                            <SettingsSection>
                                <SettingsSectionHeader>
                                    <SettingsSectionTitle>
                                        {t("WgConfiguration")}
                                    </SettingsSectionTitle>
                                    <SettingsSectionDescription>
                                        {t("WgConfigurationDescription")}
                                    </SettingsSectionDescription>
                                </SettingsSectionHeader>
                                <SettingsSectionBody>
                                    <div className="flex flex-col sm:flex-row items-center gap-4">
                                        <CopyTextBox text={wgConfig} />
                                        <div
                                            className={`relative w-fit border rounded-md`}
                                        >
                                            <div className="bg-white p-6 rounded-md">
                                                <QRCodeCanvas
                                                    value={wgConfig}
                                                    size={168}
                                                    className="mx-auto"
                                                />
                                            </div>
                                        </div>
                                    </div>
                                </SettingsSectionBody>
                            </SettingsSection>
                        )}

                        {build === "saas" &&
                            form.watch("method") === "local" && (
                                <SettingsSection>
                                    <SettingsSectionHeader>
                                        <SettingsSectionTitle>
                                            {t("remoteExitNodeSelection")}
                                        </SettingsSectionTitle>
                                        <SettingsSectionDescription>
                                            {t(
                                                "remoteExitNodeSelectionDescription"
                                            )}
                                        </SettingsSectionDescription>
                                    </SettingsSectionHeader>
                                    <SettingsSectionBody>
                                        {remoteExitNodeOptions.length > 0 ? (
                                            <StrategySelect
                                                options={remoteExitNodeOptions}
                                                defaultValue={
                                                    selectedExitNodeId
                                                }
                                                onChange={(value) => {
                                                    setSelectedExitNodeId(
                                                        value
                                                    );
                                                }}
                                                cols={1}
                                            />
                                        ) : (
                                            <Alert variant="destructive">
                                                <InfoIcon className="h-4 w-4" />
                                                <AlertTitle className="font-semibold">
                                                    {t(
                                                        "noRemoteExitNodesAvailable"
                                                    )}
                                                </AlertTitle>
                                                <AlertDescription>
                                                    {t(
                                                        "noRemoteExitNodesAvailableDescription"
                                                    )}
                                                </AlertDescription>
                                            </Alert>
                                        )}
                                    </SettingsSectionBody>
                                </SettingsSection>
                            )}
                    </SettingsContainer>

                    <div className="flex justify-end space-x-2 mt-8">
                        <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                                router.push(`/${orgId}/settings/sites`);
                            }}
                        >
                            {t("cancel")}
                        </Button>
                        <Button
                            type="button"
                            loading={createLoading}
                            disabled={createLoading}
                            onClick={() => {
                                form.handleSubmit(onSubmit)();
                            }}
                        >
                            {t("siteCreate")}
                        </Button>
                    </div>
                </div>
            )}
        </>
    );
}
