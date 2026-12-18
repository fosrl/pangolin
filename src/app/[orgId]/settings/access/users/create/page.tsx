"use client";

import CopyTextBox from "@app/components/CopyTextBox";
import {
    Credenza,
    CredenzaBody,
    CredenzaContent,
    CredenzaDescription,
    CredenzaFooter,
    CredenzaHeader,
    CredenzaTitle
} from "@app/components/Credenza";
import { StrategySelect } from "@app/components/StrategySelect";
import HeaderTitle from "@app/components/SettingsSectionTitle";
import { Button } from "@app/components/ui/button";
import { useParams, useRouter } from "next/navigation";
import { useActionState, useRef, useState, startTransition } from "react";
import {
    Form,
    FormControl,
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
import { toast } from "@app/hooks/useToast";
import { zodResolver } from "@hookform/resolvers/zod";
import { InviteUserResponse } from "@server/routers/user";
import { AxiosResponse } from "axios";
import { useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { orgQueries } from "@app/lib/queries";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { formatAxiosError } from "@app/lib/api";
import { createApiClient } from "@app/lib/api";
import { Checkbox } from "@app/components/ui/checkbox";
import { useTranslations } from "next-intl";
import { build } from "@server/build";
import IdpTypeIcon from "@app/components/IdpTypeIcon";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import OrgRolesTagField from "@app/components/OrgRolesTagField";
import {
    SettingsContainer,
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionForm,
    SettingsSectionHeader,
    SettingsSectionTitle
} from "@app/components/Settings";
import {
    supportsApiIntegration,
    usesLegacyIdentifier
} from "@app/lib/idpApiConfig";
import IdpUserIdentityFields, {
    type IdpUserIdentifierMode
} from "@app/components/IdpUserIdentityFields";

type UserType = "internal" | "oidc";

type UserOption = {
    id: string;
    title: string;
    description: string;
    disabled: boolean;
    icon?: React.ReactNode;
    idpId?: number;
    variant?: string | null;
    apiIntegrationEnabled?: boolean;
    identifierPath?: string | null;
};

function googleAzureIdentifierMode(
    option: UserOption | undefined
): IdpUserIdentifierMode {
    if (usesLegacyIdentifier(option?.variant, option?.identifierPath)) {
        return "legacy";
    }
    // the API integration isn't part of the open-source build
    return option?.apiIntegrationEnabled && build !== "oss" ? "lookup" : "id";
}

export default function Page() {
    const { orgId } = useParams();
    const router = useRouter();
    const { env } = useEnvContext();
    const api = createApiClient({ env });
    const t = useTranslations();

    const { hasSaasSubscription, isPaidUser } = usePaidStatus();
    const isPaid = isPaidUser(tierMatrix.fullRbac);
    const supportsMultipleRolesPerUser = isPaid;
    const showMultiRolePaywallMessage =
        !env.flags.disableEnterpriseFeatures &&
        ((build === "saas" && !isPaid) ||
            (build === "enterprise" && !isPaid) ||
            (build === "oss" && !isPaid));

    const [selectedOption, setSelectedOption] = useState<string | null>(
        "internal"
    );
    const [inviteLink, setInviteLink] = useState<string | null>(null);
    const [isInviteDialogOpen, setIsInviteDialogOpen] = useState(false);

    const [expiresInDays, setExpiresInDays] = useState(1);
    const [sendEmail, setSendEmail] = useState(env.email.emailEnabled);
    const [userOptions, setUserOptions] = useState<UserOption[]>([]);
    const [activeInviteRoleTagIndex, setActiveInviteRoleTagIndex] = useState<
        number | null
    >(null);
    const [activeOidcRoleTagIndex, setActiveOidcRoleTagIndex] = useState<
        number | null
    >(null);

    const roleTagsFieldSchema = z
        .array(
            z.object({
                id: z.string(),
                text: z.string()
            })
        )
        .min(1, { message: t("accessRoleSelectPlease") });

    const internalFormSchema = z.object({
        email: z.email({ message: t("emailInvalid") }),
        validForHours: z
            .string()
            .min(1, { message: t("inviteValidityDuration") }),
        roles: roleTagsFieldSchema
    });

    const idpWithAPIIntegrationFormSchema = z
        .object({
            identifierMode: z.enum(["legacy", "id", "lookup"]),
            userId: z.string().trim().optional(),
            email: z
                .email({ message: t("emailInvalid") })
                .optional()
                .or(z.literal("")),
            name: z.string().optional(),
            roles: roleTagsFieldSchema
        })
        .superRefine((values, ctx) => {
            if (values.identifierMode === "legacy" && !values.email) {
                ctx.addIssue({
                    code: "custom",
                    path: ["email"],
                    message: t("emailInvalid")
                });
            } else if (values.identifierMode !== "legacy" && !values.userId) {
                ctx.addIssue({
                    code: "custom",
                    path: ["userId"],
                    message:
                        values.identifierMode === "lookup"
                            ? t("idpUserIdOrLookupRequired")
                            : t("idpUserIdRequired")
                });
            }
        });

    const genericOidcFormSchema = z.object({
        username: z.string().min(1, { message: t("usernameRequired") }),
        email: z
            .email({ message: t("emailInvalid") })
            .optional()
            .or(z.literal("")),
        name: z.string().optional(),
        roles: roleTagsFieldSchema
    });

    const formatIdpType = (type: string) => {
        switch (type.toLowerCase()) {
            case "oidc":
                return t("idpGenericOidc");
            case "google":
                return t("idpGoogleDescription");
            case "azure":
                return t("idpAzureDescription");
            case "okta":
                return t("idpOktaDescription");
            case "jumpcloud":
                return t("idpJumpcloudDescription");
            default:
                return type;
        }
    };

    const getIdpIcon = (variant: string | null) => {
        if (!variant) return null;
        const type = variant.toLowerCase();
        return <IdpTypeIcon type={type} size={24} />;
    };

    const validFor = [
        { hours: 24, name: t("day", { count: 1 }) },
        { hours: 48, name: t("day", { count: 2 }) },
        { hours: 72, name: t("day", { count: 3 }) },
        { hours: 96, name: t("day", { count: 4 }) },
        { hours: 120, name: t("day", { count: 5 }) },
        { hours: 144, name: t("day", { count: 6 }) },
        { hours: 168, name: t("day", { count: 7 }) }
    ];

    const idpsAvailable = !(
        build === "saas" && !hasSaasSubscription(tierMatrix.orgOidc)
    );

    const {
        data: roles = [],
        isLoading: rolesLoading,
        error: rolesError
    } = useQuery(orgQueries.roles({ orgId: orgId as string }));

    const {
        data: allIdps = [],
        isLoading: idpsLoading,
        error: idpsError
    } = useQuery({
        ...orgQueries.identityProviders({
            orgId: orgId as string,
            useOrgOnlyIdp: env.app.identityProviderMode === "org"
        }),
        enabled: idpsAvailable
    });

    // IdPs that only provision users through JIT or sync can't be picked
    const idps = useMemo(
        () => allIdps.filter((idp) => idp.allowManualProvisioning !== false),
        [allIdps]
    );

    const dataLoaded = !rolesLoading && !idpsLoading;

    useEffect(() => {
        if (!rolesError) return;
        console.error(rolesError);
        toast({
            variant: "destructive",
            title: t("accessRoleErrorFetch"),
            description: formatAxiosError(
                rolesError,
                t("accessRoleErrorFetchDescription")
            )
        });
    }, [rolesError]);

    useEffect(() => {
        if (!idpsError) return;
        console.error(idpsError);
        toast({
            variant: "destructive",
            title: t("idpErrorFetch"),
            description: formatAxiosError(
                idpsError,
                t("idpErrorFetchDescription")
            )
        });
    }, [idpsError]);

    const allRoleOptions = roles.map((role) => ({
        id: role.roleId.toString(),
        text: role.name
    }));

    const invitePaywallMessage =
        build === "saas"
            ? t("singleRolePerUserPlanNotice")
            : t("singleRolePerUserEditionNotice");

    const internalForm = useForm({
        resolver: zodResolver(internalFormSchema),
        defaultValues: {
            email: "",
            validForHours: "72",
            roles: [] as { id: string; text: string }[]
        }
    });

    const idpWithAPIIntegrationForm = useForm({
        resolver: zodResolver(idpWithAPIIntegrationFormSchema),
        defaultValues: {
            identifierMode: "id" as IdpUserIdentifierMode,
            userId: "",
            email: "",
            name: "",
            roles: [] as { id: string; text: string }[]
        }
    });

    const genericOidcForm = useForm({
        resolver: zodResolver(genericOidcFormSchema),
        defaultValues: {
            username: "",
            email: "",
            name: "",
            roles: [] as { id: string; text: string }[]
        }
    });

    const prevSelectedOptionRef = useRef(selectedOption);

    // Build user options when IDPs are loaded
    useEffect(() => {
        const options: UserOption[] = [
            {
                id: "internal",
                title: t("userTypeInternal"),
                description: t("userTypeInternalDescription"),
                disabled: false
            }
        ];

        // Add IDP options
        idps.forEach((idp) => {
            options.push({
                id: `idp-${idp.idpId}`,
                title: idp.name,
                description: formatIdpType(idp.variant || idp.type),
                disabled: false,
                icon: getIdpIcon(idp.variant),
                idpId: idp.idpId,
                variant: idp.variant,
                apiIntegrationEnabled: idp.apiIntegrationEnabled,
                identifierPath: idp.identifierPath
            });
        });

        setUserOptions(options);
    }, [idps, t]);

    const [, submitInternalAction, isSubmittingInternal] = useActionState(
        onSubmitInternal,
        null
    );
    const [isSubmittingExternal, setIsSubmittingExternal] = useState(false);

    const loading = isSubmittingInternal || isSubmittingExternal;

    async function onSubmitInternal() {
        const isValid = await internalForm.trigger();
        if (!isValid) return;

        const values = internalForm.getValues();

        const roleIds = values.roles.map((r) => parseInt(r.id, 10));

        const res = await api
            .post<AxiosResponse<InviteUserResponse>>(
                `/org/${orgId}/create-invite`,
                {
                    email: values.email,
                    roleIds,
                    validHours: parseInt(values.validForHours),
                    sendEmail
                }
            )
            .catch((e) => {
                if (e.response?.status === 409) {
                    toast({
                        variant: "destructive",
                        title: t("userErrorExists"),
                        description: t("userErrorExistsDescription")
                    });
                } else {
                    toast({
                        variant: "destructive",
                        title: t("inviteError"),
                        description: formatAxiosError(
                            e,
                            t("inviteErrorDescription")
                        )
                    });
                }
            });

        if (res && res.status === 200) {
            setInviteLink(res.data.data.inviteLink);
            setExpiresInDays(parseInt(values.validForHours) / 24);
            setIsInviteDialogOpen(true);
            toast({
                variant: "default",
                title: t("userInvited"),
                description: t("userInvitedDescription")
            });
        }
    }

    async function onSubmitGoogleAzure(
        values: z.infer<typeof idpWithAPIIntegrationFormSchema>
    ) {
        const selectedUserOption = userOptions.find(
            (opt) => opt.id === selectedOption
        );
        if (!selectedUserOption?.idpId) return;

        setIsSubmittingExternal(true);

        const roleIds = values.roles.map((r) => parseInt(r.id, 10));

        const res = await api
            .put(`/org/${orgId}/user`, {
                // legacy IdPs identify users by email, otherwise the
                // permanent ID (typed, or filled in by the directory lookup)
                username:
                    values.identifierMode === "legacy"
                        ? values.email
                        : values.userId,
                email: values.email || undefined,
                name: values.name,
                type: "oidc",
                idpId: selectedUserOption.idpId,
                roleIds
            })
            .catch((e) => {
                toast({
                    variant: "destructive",
                    title: t("userErrorCreate"),
                    description: formatAxiosError(
                        e,
                        t("userErrorCreateDescription")
                    )
                });
            });

        if (res && res.status === 201) {
            toast({
                variant: "default",
                title: t("userCreated"),
                description: t("userCreatedDescription")
            });
            router.push(`/${orgId}/settings/access/users`);
        }

        setIsSubmittingExternal(false);
    }

    async function onSubmitGenericOidc(
        values: z.infer<typeof genericOidcFormSchema>
    ) {
        const selectedUserOption = userOptions.find(
            (opt) => opt.id === selectedOption
        );
        if (!selectedUserOption?.idpId) return;

        setIsSubmittingExternal(true);

        const roleIds = values.roles.map((r) => parseInt(r.id, 10));

        const res = await api
            .put(`/org/${orgId}/user`, {
                username: values.username,
                email: values.email || undefined,
                name: values.name,
                type: "oidc",
                idpId: selectedUserOption.idpId,
                roleIds
            })
            .catch((e) => {
                toast({
                    variant: "destructive",
                    title: t("userErrorCreate"),
                    description: formatAxiosError(
                        e,
                        t("userErrorCreateDescription")
                    )
                });
            });

        if (res && res.status === 201) {
            toast({
                variant: "default",
                title: t("userCreated"),
                description: t("userCreatedDescription")
            });
            router.push(`/${orgId}/settings/access/users`);
        }

        setIsSubmittingExternal(false);
    }

    function handleUserTypeChange(value: string) {
        if (prevSelectedOptionRef.current === value) {
            return;
        }

        prevSelectedOptionRef.current = value;
        setSelectedOption(value);

        if (value === "internal") {
            setSendEmail(env.email.emailEnabled);
            internalForm.reset();
            setInviteLink(null);
            setIsInviteDialogOpen(false);
            setExpiresInDays(1);
        } else {
            idpWithAPIIntegrationForm.reset({
                identifierMode: googleAzureIdentifierMode(
                    userOptions.find((opt) => opt.id === value)
                ),
                userId: "",
                email: "",
                name: "",
                roles: []
            });
            genericOidcForm.reset();
        }
    }

    const selectedUserOption = userOptions.find(
        (opt) => opt.id === selectedOption
    );
    const googleAzureMode = googleAzureIdentifierMode(selectedUserOption);

    return (
        <>
            <div className="flex justify-between">
                <HeaderTitle
                    title={t("accessUserCreate")}
                    description={t("accessUserCreateDescription")}
                />
                <Button
                    variant="outline"
                    onClick={() => {
                        router.push(`/${orgId}/settings/access/users`);
                    }}
                >
                    {t("userSeeAll")}
                </Button>
            </div>

            <div>
                <SettingsContainer>
                    {userOptions.length > 1 ? (
                        <SettingsSection>
                            <SettingsSectionHeader>
                                <SettingsSectionTitle>
                                    {t("userTypeTitle")}
                                </SettingsSectionTitle>
                                <SettingsSectionDescription>
                                    {t("userTypeDescription")}
                                </SettingsSectionDescription>
                            </SettingsSectionHeader>
                            <SettingsSectionBody>
                                <StrategySelect
                                    options={userOptions}
                                    value={selectedOption}
                                    onChange={handleUserTypeChange}
                                    cols={3}
                                />
                            </SettingsSectionBody>
                        </SettingsSection>
                    ) : null}

                    {selectedOption === "internal" && dataLoaded && (
                        <SettingsSection>
                            <SettingsSectionHeader>
                                <SettingsSectionTitle>
                                    {t("userSettings")}
                                </SettingsSectionTitle>
                                <SettingsSectionDescription>
                                    {t("userSettingsDescription")}
                                </SettingsSectionDescription>
                            </SettingsSectionHeader>
                            <SettingsSectionBody>
                                <SettingsSectionForm>
                                    <Form {...internalForm}>
                                        <form
                                            onSubmit={(e) => {
                                                e.preventDefault();
                                                startTransition(() => {
                                                    submitInternalAction();
                                                });
                                            }}
                                            className="space-y-4"
                                            id="create-user-form"
                                        >
                                            <FormField
                                                control={internalForm.control}
                                                name="email"
                                                render={({ field }) => (
                                                    <FormItem>
                                                        <FormLabel>
                                                            {t("email")}
                                                        </FormLabel>
                                                        <FormControl>
                                                            <Input {...field} />
                                                        </FormControl>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />

                                            {env.email.emailEnabled && (
                                                <div className="flex items-center space-x-2">
                                                    <Checkbox
                                                        id="send-email"
                                                        checked={sendEmail}
                                                        onCheckedChange={(e) =>
                                                            setSendEmail(
                                                                e as boolean
                                                            )
                                                        }
                                                    />
                                                    <label
                                                        htmlFor="send-email"
                                                        className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
                                                    >
                                                        {t("inviteEmailSent")}
                                                    </label>
                                                </div>
                                            )}

                                            <FormField
                                                control={internalForm.control}
                                                name="validForHours"
                                                render={({ field }) => (
                                                    <FormItem>
                                                        <FormLabel>
                                                            {t("inviteValid")}
                                                        </FormLabel>
                                                        <Select
                                                            onValueChange={
                                                                field.onChange
                                                            }
                                                            defaultValue={
                                                                field.value
                                                            }
                                                        >
                                                            <FormControl>
                                                                <SelectTrigger className="w-full">
                                                                    <SelectValue
                                                                        placeholder={t(
                                                                            "selectDuration"
                                                                        )}
                                                                    />
                                                                </SelectTrigger>
                                                            </FormControl>
                                                            <SelectContent>
                                                                {validFor.map(
                                                                    (
                                                                        option
                                                                    ) => (
                                                                        <SelectItem
                                                                            key={
                                                                                option.hours
                                                                            }
                                                                            value={option.hours.toString()}
                                                                        >
                                                                            {
                                                                                option.name
                                                                            }
                                                                        </SelectItem>
                                                                    )
                                                                )}
                                                            </SelectContent>
                                                        </Select>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />

                                            <OrgRolesTagField
                                                form={internalForm}
                                                name="roles"
                                                orgId={orgId as string}
                                                supportsMultipleRolesPerUser={
                                                    supportsMultipleRolesPerUser
                                                }
                                                showMultiRolePaywallMessage={
                                                    showMultiRolePaywallMessage
                                                }
                                                paywallMessage={
                                                    invitePaywallMessage
                                                }
                                            />
                                        </form>
                                    </Form>
                                </SettingsSectionForm>
                            </SettingsSectionBody>
                        </SettingsSection>
                    )}

                    {selectedOption &&
                        selectedOption !== "internal" &&
                        dataLoaded && (
                            <SettingsSection>
                                <SettingsSectionHeader>
                                    <SettingsSectionTitle>
                                        {t("userSettings")}
                                    </SettingsSectionTitle>
                                    <SettingsSectionDescription>
                                        {t("userSettingsDescription")}
                                    </SettingsSectionDescription>
                                </SettingsSectionHeader>
                                <SettingsSectionBody>
                                    <SettingsSectionForm>
                                        {/* Idp with API integration Form */}
                                        {(() => {
                                            const selectedUserOption =
                                                userOptions.find(
                                                    (opt) =>
                                                        opt.id ===
                                                        selectedOption
                                                );
                                            return supportsApiIntegration(
                                                selectedUserOption?.variant
                                            );
                                        })() && (
                                            <Form
                                                {...idpWithAPIIntegrationForm}
                                            >
                                                <form
                                                    onSubmit={idpWithAPIIntegrationForm.handleSubmit(
                                                        onSubmitGoogleAzure
                                                    )}
                                                    className="space-y-4"
                                                    id="create-user-form"
                                                >
                                                    {selectedUserOption?.idpId && (
                                                        <IdpUserIdentityFields
                                                            key={
                                                                selectedUserOption.idpId
                                                            }
                                                            form={
                                                                idpWithAPIIntegrationForm
                                                            }
                                                            mode={
                                                                googleAzureMode
                                                            }
                                                            variant={
                                                                selectedUserOption.variant
                                                            }
                                                            orgId={
                                                                orgId as string
                                                            }
                                                            idpId={
                                                                selectedUserOption.idpId
                                                            }
                                                        />
                                                    )}

                                                    <FormField
                                                        control={
                                                            idpWithAPIIntegrationForm.control
                                                        }
                                                        name="name"
                                                        render={({ field }) => (
                                                            <FormItem>
                                                                <FormLabel>
                                                                    {t(
                                                                        "nameOptional"
                                                                    )}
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

                                                    <OrgRolesTagField
                                                        form={
                                                            idpWithAPIIntegrationForm
                                                        }
                                                        name="roles"
                                                        orgId={orgId as string}
                                                        supportsMultipleRolesPerUser={
                                                            supportsMultipleRolesPerUser
                                                        }
                                                        showMultiRolePaywallMessage={
                                                            showMultiRolePaywallMessage
                                                        }
                                                        paywallMessage={
                                                            invitePaywallMessage
                                                        }
                                                    />
                                                </form>
                                            </Form>
                                        )}

                                        {/* Generic OIDC Form */}
                                        {(() => {
                                            const selectedUserOption =
                                                userOptions.find(
                                                    (opt) =>
                                                        opt.id ===
                                                        selectedOption
                                                );
                                            return !supportsApiIntegration(
                                                selectedUserOption?.variant
                                            );
                                        })() && (
                                            <Form {...genericOidcForm}>
                                                <form
                                                    onSubmit={genericOidcForm.handleSubmit(
                                                        onSubmitGenericOidc
                                                    )}
                                                    className="space-y-4"
                                                    id="create-user-form"
                                                >
                                                    <FormField
                                                        control={
                                                            genericOidcForm.control
                                                        }
                                                        name="username"
                                                        render={({ field }) => (
                                                            <FormItem>
                                                                <FormLabel>
                                                                    {t(
                                                                        "username"
                                                                    )}
                                                                </FormLabel>
                                                                <FormControl>
                                                                    <Input
                                                                        {...field}
                                                                    />
                                                                </FormControl>
                                                                <p className="text-sm text-muted-foreground mt-1">
                                                                    {t(
                                                                        "usernameUniq"
                                                                    )}
                                                                </p>
                                                                <FormMessage />
                                                            </FormItem>
                                                        )}
                                                    />

                                                    <FormField
                                                        control={
                                                            genericOidcForm.control
                                                        }
                                                        name="email"
                                                        render={({ field }) => (
                                                            <FormItem>
                                                                <FormLabel>
                                                                    {t(
                                                                        "emailOptional"
                                                                    )}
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

                                                    <FormField
                                                        control={
                                                            genericOidcForm.control
                                                        }
                                                        name="name"
                                                        render={({ field }) => (
                                                            <FormItem>
                                                                <FormLabel>
                                                                    {t(
                                                                        "nameOptional"
                                                                    )}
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

                                                    <OrgRolesTagField
                                                        form={genericOidcForm}
                                                        name="roles"
                                                        orgId={orgId as string}
                                                        supportsMultipleRolesPerUser={
                                                            supportsMultipleRolesPerUser
                                                        }
                                                        showMultiRolePaywallMessage={
                                                            showMultiRolePaywallMessage
                                                        }
                                                        paywallMessage={
                                                            invitePaywallMessage
                                                        }
                                                    />
                                                </form>
                                            </Form>
                                        )}
                                    </SettingsSectionForm>
                                </SettingsSectionBody>
                            </SettingsSection>
                        )}
                </SettingsContainer>

                <div className="flex justify-end space-x-2 mt-8">
                    {selectedOption && dataLoaded && (
                        <Button
                            type="submit"
                            form="create-user-form"
                            loading={loading}
                            disabled={loading}
                        >
                            {t("accessUserCreate")}
                        </Button>
                    )}
                </div>
            </div>

            <Credenza
                open={isInviteDialogOpen}
                onOpenChange={(open) => {
                    setIsInviteDialogOpen(open);
                    if (!open) {
                        setInviteLink(null);
                    }
                }}
            >
                <CredenzaContent>
                    <CredenzaHeader>
                        <CredenzaTitle>{t("userInvited")}</CredenzaTitle>
                        <CredenzaDescription>
                            {sendEmail
                                ? t("inviteEmailSentDescription")
                                : t("inviteSentDescription")}
                        </CredenzaDescription>
                    </CredenzaHeader>
                    <CredenzaBody>
                        <div className="space-y-4">
                            <p>
                                {t("inviteExpiresIn", {
                                    days: expiresInDays
                                })}
                            </p>
                            {inviteLink && <CopyTextBox text={inviteLink} />}
                        </div>
                    </CredenzaBody>
                    <CredenzaFooter>
                        <Button
                            onClick={() =>
                                router.push(`/${orgId}/settings/access/users`)
                            }
                        >
                            {t("done")}
                        </Button>
                    </CredenzaFooter>
                </CredenzaContent>
            </Credenza>
        </>
    );
}
