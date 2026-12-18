"use client";

import CopyToClipboard from "@app/components/CopyToClipboard";
import IdpIdentifierChangeDialog from "@app/components/IdpIdentifierChangeDialog";
import IdpSessionRevalidationDescription from "@app/components/IdpSessionRevalidationDescription";
import LearnMoreLink from "@app/components/LearnMoreLink";
import { PaidFeaturesAlert } from "@app/components/PaidFeaturesAlert";
import {
    SettingsContainer,
    SettingsFormCell,
    SettingsFormGrid,
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionFooter,
    SettingsSectionForm,
    SettingsSectionHeader,
    SettingsSectionTitle,
    SettingsSubsectionDescription,
    SettingsSubsectionHeader,
    SettingsSubsectionTitle
} from "@app/components/Settings";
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
    SelectTrigger,
    SelectValue
} from "@app/components/ui/select";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { useIdpContext } from "@app/hooks/useIdpContext";
import { usePaidStatus } from "@app/hooks/usePaidStatus";
import { zodResolver } from "@hookform/resolvers/zod";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import { resolveEndSessionUrl } from "@server/lib/idp/endSessionUrl";
import {
    JUMPCLOUD_REGIONS,
    jumpcloudRegion,
    jumpcloudUrls
} from "@server/lib/idp/jumpcloudRegions";
import { useTranslations } from "next-intl";
import { useState } from "react";
import {
    useForm,
    useWatch,
    type Control,
    type FieldPath
} from "react-hook-form";
import { z } from "zod";
import { useSaveIdp } from "./useSaveIdp";

/** Azure URL format: https://login.microsoftonline.com/{tenant-id}/oauth2/v2.0/authorize */
export function azureTenantId(authUrl: string | undefined): string {
    return (
        authUrl?.match(/login\.microsoftonline\.com\/([^/]+)\/oauth2/)?.[1] ??
        ""
    );
}

function azureUrls(tenantId: string) {
    return {
        authUrl: `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/authorize`,
        tokenUrl: `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`
    };
}
/**
 * Okta URL formats:
 * - custom auth server: https://{okta-domain}/oauth2/{auth-server-id}/v1/authorize
 * - org auth server:    https://{okta-domain}/oauth2/v1/authorize (authServerId = "")
 */
export function oktaUrlParts(authUrl: string | undefined): {
    oktaDomain: string;
    authServerId: string;
} {
    const match = authUrl?.match(
        /^https?:\/\/([^/]+)\/oauth2\/(?:([^/]+)\/)?v1\//
    );
    return {
        oktaDomain: match?.[1] ?? "",
        authServerId: match?.[2] ?? ""
    };
}

/** A blank `authServerId` targets the org auth server. */
function oktaUrls(oktaDomain: string, authServerId?: string) {
    const base = authServerId?.trim()
        ? `https://${oktaDomain}/oauth2/${authServerId.trim()}/v1`
        : `https://${oktaDomain}/oauth2/v1`;
    return {
        authUrl: `${base}/authorize`,
        tokenUrl: `${base}/token`
    };
}

/**
 * "OAuth" tab: the OAuth client, (generic OIDC) the token claims, signing out
 * of the IdP on logout, and session revalidation, which redeems refresh tokens
 * at the client's token endpoint.
 */
export default function IdpOAuthTab() {
    const { env } = useEnvContext();
    const { idp } = useIdpContext();
    return (
        <SettingsContainer>
            <OAuthSection />
            {/* remounted when the tenant or region changes, so its form doesn't
                keep (and save) the previous one's derived logout URL */}
            <SignOutSection key={idp.idpOidcConfig?.authUrl} />
            {!env.flags.disableEnterpriseFeatures && (
                <SessionRevalidationSection />
            )}
        </SettingsContainer>
    );
}

function TextField<T extends Record<string, unknown>>({
    control,
    name,
    label,
    description,
    type
}: {
    control: Control<T>;
    name: FieldPath<T>;
    label: string;
    description?: string;
    type?: string;
}) {
    return (
        <FormField
            control={control}
            name={name}
            render={({ field }) => (
                <FormItem>
                    <FormLabel>{label}</FormLabel>
                    <FormControl>
                        <Input
                            {...field}
                            value={(field.value as string | undefined) ?? ""}
                            type={type}
                            autoComplete="off"
                        />
                    </FormControl>
                    {description && (
                        <FormDescription>{description}</FormDescription>
                    )}
                    <FormMessage />
                </FormItem>
            )}
        />
    );
}

/**
 * The OAuth client and, for generic OIDC, the token claims: one form, one save,
 * each part under its own subsection.
 */
function OAuthSection() {
    const t = useTranslations();
    const { idp, variant } = useIdpContext();
    const { save, saving } = useSaveIdp();
    const config = idp.idpOidcConfig;
    const isOidc = variant === "oidc";
    // a new identifier changes every user's username: confirmed before saving
    const [pending, setPending] = useState<Values | null>(null);
    const schema = z.object({
        clientId: z.string().min(1, { message: t("idpClientIdRequired") }),
        clientSecret: z
            .string()
            .min(1, { message: t("idpClientSecretRequired") }),
        tenantId:
            variant === "azure"
                ? z.string().min(1, { message: t("idpTenantIdRequired") })
                : z.string().optional(),
        oktaDomain:
            variant === "okta"
                ? z
                      .string()
                      .trim()
                      .regex(/^[a-z0-9.-]+$/i, {
                          message: t("idpOktaDomainInvalid")
                      })
                : z.string().optional(),
        // blank = Okta's org auth server
        authServerId: z.string().trim().optional(),
        region:
            variant === "jumpcloud"
                ? z.enum(JUMPCLOUD_REGIONS, { message: t("selectRegion") })
                : z.enum(JUMPCLOUD_REGIONS).optional(),
        authUrl: isOidc
            ? z.url({ message: t("idpErrorAuthUrlInvalid") })
            : z.string().optional(),
        tokenUrl: isOidc
            ? z.url({ message: t("idpErrorTokenUrlInvalid") })
            : z.string().optional(),
        identifierPath: isOidc
            ? z.string().min(1, { message: t("idpPathRequired") })
            : z.string().optional(),
        emailPath: z.string().optional(),
        namePath: z.string().optional(),
        scopes: isOidc
            ? z.string().min(1, { message: t("idpScopeRequired") })
            : z.string().optional()
    });
    type Values = z.infer<typeof schema>;
    const form = useForm<Values>({
        resolver: zodResolver(schema),
        defaultValues: {
            clientId: config?.clientId ?? "",
            // the saved secret, masked (a new IdP has none yet)
            clientSecret: config?.clientSecret ?? "",
            tenantId: azureTenantId(config?.authUrl),
            ...oktaUrlParts(config?.authUrl),
            region: jumpcloudRegion(config?.authUrl) ?? "us",
            authUrl: config?.authUrl ?? "",
            tokenUrl: config?.tokenUrl ?? "",
            identifierPath: config?.identifierPath ?? "sub",
            emailPath: config?.emailPath ?? "",
            namePath: config?.namePath ?? "",
            scopes: config?.scopes ?? "openid profile email"
        }
    });

    async function persist(values: Values) {
        const payload: Record<string, unknown> = { clientId: values.clientId };
        if (values.clientSecret !== config?.clientSecret) {
            payload.clientSecret = values.clientSecret;
        }
        if (variant === "azure") {
            Object.assign(payload, azureUrls(values.tenantId ?? ""));
        } else if (variant === "okta") {
            Object.assign(
                payload,
                oktaUrls(values.oktaDomain ?? "", values.authServerId)
            );
        } else if (variant === "jumpcloud" && values.region) {
            const { authUrl, tokenUrl } = jumpcloudUrls(values.region);
            Object.assign(payload, { authUrl, tokenUrl });
        } else if (isOidc) {
            Object.assign(payload, {
                authUrl: values.authUrl,
                tokenUrl: values.tokenUrl,
                identifierPath: values.identifierPath,
                emailPath: values.emailPath ?? "",
                namePath: values.namePath ?? "",
                scopes: values.scopes
            });
        }
        if (await save(payload)) form.reset(values);
    }

    async function onSubmit(values: Values) {
        if (isOidc && values.identifierPath !== config?.identifierPath) {
            setPending(values);
            return;
        }
        await persist(values);
    }

    let descriptions;
    const regionLabels = {
        us: t("idpJumpcloudRegionUs"),
        eu: t("idpJumpcloudRegionEu"),
        in: t("idpJumpcloudRegionIn")
    };
    switch (variant) {
        case "google":
            descriptions = {
                section: t("idpConnectionClientDescriptionGoogle"),
                clientId: t("idpGoogleClientIdDescription"),
                clientSecret: t("idpGoogleClientSecretDescription")
            };
            break;
        case "azure":
            descriptions = {
                section: t("idpConnectionClientDescriptionAzure"),
                clientId: t("idpAzureClientIdDescription"),
                clientSecret: t("idpAzureClientSecretDescription")
            };
            break;
        case "okta":
            descriptions = {
                section: t("idpConnectionClientDescriptionOkta"),
                clientId: t("idpOktaClientIdDescription"),
                clientSecret: t("idpOktaClientSecretDescription")
            };
            break;

        default:
            descriptions = {
                section: t("idpConnectionClientDescriptionOidc"),
                clientId: t("idpClientIdDescription"),
                clientSecret: t("idpClientSecretDescription")
            };
            break;
    }

    const clientFields = (
        <SettingsFormGrid>
            {variant === "azure" && (
                <SettingsFormCell span="half">
                    <TextField
                        control={form.control}
                        name="tenantId"
                        label={t("idpTenantId")}
                        description={t("idpAzureTenantIdDescription")}
                    />
                </SettingsFormCell>
            )}
            {variant === "okta" && (
                <>
                    <SettingsFormCell span="half">
                        <TextField
                            control={form.control}
                            name="oktaDomain"
                            label={t("idpOktaDomain")}
                            description={t("idpOktaDomainDescription")}
                        />
                    </SettingsFormCell>
                    <SettingsFormCell span="half">
                        <TextField
                            control={form.control}
                            name="authServerId"
                            label={t("idpOktaAuthServerId")}
                            description={t("idpOktaAuthServerIdDescription")}
                        />
                    </SettingsFormCell>
                </>
            )}
            {variant === "jumpcloud" && (
                <SettingsFormCell span="half">
                    <FormField
                        control={form.control}
                        name="region"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t("region")}</FormLabel>
                                <Select
                                    value={field.value ?? ""}
                                    onValueChange={field.onChange}
                                >
                                    <FormControl>
                                        <SelectTrigger className="w-full">
                                            <SelectValue
                                                placeholder={t("selectRegion")}
                                            />
                                        </SelectTrigger>
                                    </FormControl>
                                    <SelectContent>
                                        {JUMPCLOUD_REGIONS.map((region) => (
                                            <SelectItem
                                                key={region}
                                                value={region}
                                            >
                                                {regionLabels[region]}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                                <FormDescription>
                                    {t("idpJumpcloudRegionDescription")}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                </SettingsFormCell>
            )}
            <SettingsFormCell span="half">
                <TextField
                    control={form.control}
                    name="clientId"
                    label={t("idpClientId")}
                    description={descriptions.clientId}
                />
            </SettingsFormCell>
            <SettingsFormCell span="half">
                <TextField
                    control={form.control}
                    name="clientSecret"
                    type="password"
                    label={t("idpClientSecret")}
                    description={descriptions.clientSecret}
                />
            </SettingsFormCell>
            {isOidc && (
                <>
                    <SettingsFormCell span="half">
                        <TextField
                            control={form.control}
                            name="authUrl"
                            label={t("idpAuthUrl")}
                            description={t("idpAuthUrlDescription")}
                        />
                    </SettingsFormCell>
                    <SettingsFormCell span="half">
                        <TextField
                            control={form.control}
                            name="tokenUrl"
                            label={t("idpTokenUrl")}
                            description={t("idpTokenUrlDescription")}
                        />
                    </SettingsFormCell>
                </>
            )}
        </SettingsFormGrid>
    );

    return (
        <SettingsSection>
            <SettingsSectionHeader>
                <SettingsSectionTitle>
                    {t("idpConnectionClientTitle")}
                </SettingsSectionTitle>
                <SettingsSectionDescription>
                    {descriptions.section}{" "}
                    <LearnMoreLink
                        href={`/manage/identity-providers/${
                            variant === "google"
                                ? "google"
                                : variant === "azure"
                                  ? "azure"
                                  : "openid-connect"
                        }`}
                    />
                </SettingsSectionDescription>
            </SettingsSectionHeader>
            <SettingsSectionBody>
                <SettingsSectionForm variant="half">
                    <Form {...form}>
                        <form
                            id="idp-oauth-form"
                            className="space-y-6"
                            onSubmit={form.handleSubmit(onSubmit)}
                        >
                            {isOidc ? (
                                <>
                                    <div className="space-y-4">
                                        <SettingsSubsectionHeader>
                                            <SettingsSubsectionTitle>
                                                {t("idpOidcConfigure")}
                                            </SettingsSubsectionTitle>
                                            <SettingsSubsectionDescription>
                                                {t(
                                                    "idpOidcConfigureDescription"
                                                )}
                                            </SettingsSubsectionDescription>
                                        </SettingsSubsectionHeader>
                                        {clientFields}
                                    </div>
                                    <div className="space-y-4">
                                        <SettingsSubsectionHeader>
                                            <SettingsSubsectionTitle>
                                                {t("idpToken")}
                                            </SettingsSubsectionTitle>
                                            <SettingsSubsectionDescription>
                                                {t("idpTokenDescription")}{" "}
                                                <LearnMoreLink href="/manage/identity-providers/openid-connect#token-configuration" />
                                            </SettingsSubsectionDescription>
                                        </SettingsSubsectionHeader>
                                        <SettingsFormGrid>
                                            <SettingsFormCell span="half">
                                                <TextField
                                                    control={form.control}
                                                    name="identifierPath"
                                                    label={t(
                                                        "idpJmespathLabel"
                                                    )}
                                                    description={t(
                                                        "idpJmespathLabelDescription"
                                                    )}
                                                />
                                            </SettingsFormCell>
                                            <SettingsFormCell span="half">
                                                <TextField
                                                    control={form.control}
                                                    name="scopes"
                                                    label={t(
                                                        "idpOidcConfigureScopes"
                                                    )}
                                                    description={t(
                                                        "idpOidcConfigureScopesDescription"
                                                    )}
                                                />
                                            </SettingsFormCell>
                                            <SettingsFormCell span="half">
                                                <TextField
                                                    control={form.control}
                                                    name="emailPath"
                                                    label={t(
                                                        "idpJmespathEmailPathOptional"
                                                    )}
                                                    description={t(
                                                        "idpJmespathEmailPathOptionalDescription"
                                                    )}
                                                />
                                            </SettingsFormCell>
                                            <SettingsFormCell span="half">
                                                <TextField
                                                    control={form.control}
                                                    name="namePath"
                                                    label={t(
                                                        "idpJmespathNamePathOptional"
                                                    )}
                                                    description={t(
                                                        "idpJmespathNamePathOptionalDescription"
                                                    )}
                                                />
                                            </SettingsFormCell>
                                        </SettingsFormGrid>
                                    </div>
                                </>
                            ) : (
                                clientFields
                            )}
                        </form>
                    </Form>
                </SettingsSectionForm>
            </SettingsSectionBody>
            <SettingsSectionFooter>
                <Button
                    type="submit"
                    form="idp-oauth-form"
                    loading={saving}
                    disabled={saving}
                >
                    {t("saveSettings")}
                </Button>
            </SettingsSectionFooter>
            <IdpIdentifierChangeDialog
                open={pending !== null}
                setOpen={(open) => {
                    if (!open) setPending(null);
                }}
                onConfirm={async () => {
                    if (pending) await persist(pending);
                    setPending(null);
                }}
            />
        </SettingsSection>
    );
}

/**
 * RP-initiated logout: after a Pangolin logout the browser goes to the IdP's
 * end-session endpoint, so the IdP session ends too. Google has none.
 */
function SignOutSection() {
    const t = useTranslations();
    const { env } = useEnvContext();
    const { idp, variant } = useIdpContext();
    const { save, saving } = useSaveIdp();
    const config = idp.idpOidcConfig;
    // Azure and Okta derive the endpoint from the authorize URL, so the URL is an override
    // Azure and JumpCloud derive the endpoint from the tenant or region, so the
    // URL is an override
    const urlRequired = variant === "oidc";
    // the derived logout endpoint, prefilled so admins see nothing is needed
    const derivedEndSessionUrl =
        resolveEndSessionUrl({
            variant,
            authUrl: config?.authUrl ?? "",
            endSessionUrl: null
        }) ?? "";

    const schema = z
        .object({
            rpLogoutEnabled: z.boolean(),
            endSessionUrl: z.union([
                z.url({ message: t("idpEndSessionUrlInvalid") }),
                z.literal("")
            ])
        })
        .refine((v) => !urlRequired || !v.rpLogoutEnabled || v.endSessionUrl, {
            message: t("idpEndSessionUrlRequired"),
            path: ["endSessionUrl"]
        });
    type Values = z.infer<typeof schema>;
    const form = useForm<Values>({
        resolver: zodResolver(schema),
        defaultValues: {
            rpLogoutEnabled: Boolean(config?.rpLogoutEnabled),
            endSessionUrl: config?.endSessionUrl || derivedEndSessionUrl
        }
    });
    const rpLogoutEnabled = useWatch({
        control: form.control,
        name: "rpLogoutEnabled"
    });

    if (variant === "google") return null;

    const postLogoutRedirectUri = `${env.app.dashboardUrl}/auth/login`;

    return (
        <SettingsSection>
            <SettingsSectionHeader>
                <SettingsSectionTitle>
                    {t("idpSignOutTitle")}
                </SettingsSectionTitle>
                <SettingsSectionDescription>
                    {t("idpSignOutDescription")}{" "}
                    <LearnMoreLink href="/manage/identity-providers/sign-out" />
                </SettingsSectionDescription>
            </SettingsSectionHeader>
            <SettingsSectionBody>
                <SettingsSectionForm variant="half">
                    <Form {...form}>
                        <form
                            id="idp-sign-out-form"
                            className="space-y-6"
                            onSubmit={form.handleSubmit(async (values) => {
                                // the derived URL is saved as empty, so it
                                // keeps following the tenant or region
                                const endSessionUrl =
                                    values.endSessionUrl ===
                                    derivedEndSessionUrl
                                        ? ""
                                        : values.endSessionUrl;
                                if (await save({ ...values, endSessionUrl })) {
                                    form.reset(values);
                                }
                            })}
                        >
                            <SwitchInput
                                id="idp-rp-logout"
                                label={t("idpRpLogoutEnable")}
                                description={t("idpRpLogoutEnableDescription")}
                                checked={rpLogoutEnabled}
                                onCheckedChange={(checked) =>
                                    form.setValue("rpLogoutEnabled", checked, {
                                        shouldDirty: true
                                    })
                                }
                            />
                            {rpLogoutEnabled && (
                                <>
                                    <TextField
                                        control={form.control}
                                        name="endSessionUrl"
                                        label={t("idpEndSessionUrl")}
                                        description={
                                            urlRequired
                                                ? t(
                                                      "idpEndSessionUrlDescription"
                                                  )
                                                : variant === "okta"
                                                  ? t(
                                                        "idpEndSessionUrlOktaDescription"
                                                    )
                                                  : variant === "jumpcloud"
                                                    ? t(
                                                          "idpEndSessionUrlJumpcloudDescription"
                                                      )
                                                    : t(
                                                          "idpEndSessionUrlAzureDescription"
                                                      )
                                        }
                                    />
                                    <div className="space-y-2">
                                        <p className="text-sm font-medium">
                                            {t("idpPostLogoutRedirectUri")}
                                        </p>
                                        <CopyToClipboard
                                            text={postLogoutRedirectUri}
                                        />
                                        <p className="text-sm text-muted-foreground">
                                            {t(
                                                "idpPostLogoutRedirectUriDescription"
                                            )}
                                        </p>
                                    </div>
                                </>
                            )}
                        </form>
                    </Form>
                </SettingsSectionForm>
            </SettingsSectionBody>
            <SettingsSectionFooter>
                <Button
                    type="submit"
                    form="idp-sign-out-form"
                    loading={saving}
                    disabled={saving}
                >
                    {t("saveSettings")}
                </Button>
            </SettingsSectionFooter>
        </SettingsSection>
    );
}

function SessionRevalidationSection() {
    const t = useTranslations();
    const { isPaidUser } = usePaidStatus();
    const { idp } = useIdpContext();
    const { save, saving } = useSaveIdp();

    const schema = z.object({ sessionRevalidation: z.boolean() });
    type Values = z.infer<typeof schema>;
    const form = useForm<Values>({
        resolver: zodResolver(schema),
        defaultValues: {
            sessionRevalidation: Boolean(idp.idp.sessionRevalidation)
        }
    });
    const sessionRevalidation = useWatch({
        control: form.control,
        name: "sessionRevalidation"
    });

    return (
        <SettingsSection>
            <SettingsSectionHeader>
                <SettingsSectionTitle>
                    {t("idpSessionRevalidation")}
                </SettingsSectionTitle>
                <SettingsSectionDescription>
                    <IdpSessionRevalidationDescription />
                </SettingsSectionDescription>
            </SettingsSectionHeader>
            <SettingsSectionBody>
                <PaidFeaturesAlert tiers={tierMatrix.sessionRevalidation} />
                <SettingsSectionForm variant="half">
                    <Form {...form}>
                        <form
                            id="idp-session-revalidation-form"
                            onSubmit={form.handleSubmit(async (values) => {
                                // the server adds the scopes revalidation needs
                                if (await save(values)) form.reset(values);
                            })}
                        >
                            <SwitchInput
                                id="idp-session-revalidation"
                                label={t("idpSessionRevalidationEnable")}
                                checked={sessionRevalidation}
                                onCheckedChange={(checked) =>
                                    form.setValue(
                                        "sessionRevalidation",
                                        checked,
                                        { shouldDirty: true }
                                    )
                                }
                                disabled={
                                    !isPaidUser(tierMatrix.sessionRevalidation)
                                }
                            />
                        </form>
                    </Form>
                </SettingsSectionForm>
            </SettingsSectionBody>
            <SettingsSectionFooter>
                <Button
                    type="submit"
                    form="idp-session-revalidation-form"
                    loading={saving}
                    disabled={saving}
                >
                    {t("saveSettings")}
                </Button>
            </SettingsSectionFooter>
        </SettingsSection>
    );
}
