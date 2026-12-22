"use client";

import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { AxiosResponse } from "axios";
import { Bot, Building2, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
    Card,
    CardContent,
    CardFooter,
    CardHeader
} from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { CheckboxWithLabel } from "@/components/ui/checkbox";
import {
    Form,
    FormControl,
    FormDescription,
    FormField,
    FormItem
} from "@/components/ui/form";
import BrandingLogo from "@app/components/BrandingLogo";
import UserProfileCard from "@app/components/UserProfileCard";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { useLicenseStatusContext } from "@app/hooks/useLicenseStatusContext";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import type {
    DecideMcpAuthorizationRequestResponse,
    GetMcpAuthorizationRequestResponse
} from "@server/routers/mcpOAuth";

const formSchema = z.object({
    readOnly: z.boolean(),
    serverAdmin: z.boolean()
});

type McpAuthorizeFormProps = {
    requestId: string;
    /** null when the request couldn't be loaded */
    request: GetMcpAuthorizationRequestResponse | null;
    /** this page, to come back to after switching accounts */
    pagePath: string;
    userLabel: string;
};

export default function McpAuthorizeForm({
    requestId,
    request,
    pagePath,
    userLabel
}: McpAuthorizeFormProps) {
    const t = useTranslations();
    const router = useRouter();
    const { env } = useEnvContext();
    const { isUnlocked } = useLicenseStatusContext();
    const api = createApiClient({ env });

    const [error, setError] = useState<string | null>(
        request ? null : t("mcpAuthorizeInvalidRequest")
    );
    const [decision, setDecision] = useState<"approve" | "deny" | null>(null);

    const form = useForm({
        resolver: zodResolver(formSchema),
        defaultValues: {
            readOnly: request?.readOnlyRequested ?? false,
            // off by default: the user has to choose it
            serverAdmin: false
        }
    });
    const readOnly = useWatch({ control: form.control, name: "readOnly" });
    const serverAdmin = useWatch({
        control: form.control,
        name: "serverAdmin"
    });

    const logoWidth = isUnlocked()
        ? env.branding.logo?.authPage?.width || 175
        : 175;
    const logoHeight = isUnlocked()
        ? env.branding.logo?.authPage?.height || 44
        : 44;

    const clientName = request?.clientName || t("mcpAuthorizeUnknownClient");
    const hasAdminOrgs = !!request && request.adminOrgs.length > 0;
    const canApprove = !!request && (hasAdminOrgs || request.serverAdmin);
    const canAllow = hasAdminOrgs || serverAdmin;

    async function decide(choice: "approve" | "deny") {
        setError(null);
        setDecision(choice);
        try {
            const path = `/mcp-oauth/request/${encodeURIComponent(requestId)}/${choice}`;
            const res = await api.post<
                AxiosResponse<DecideMcpAuthorizationRequestResponse>
            >(
                path,
                choice === "approve"
                    ? {
                          readOnly: form.getValues("readOnly"),
                          serverAdmin:
                              !!request?.serverAdmin &&
                              form.getValues("serverAdmin")
                      }
                    : {}
            );
            // back to the MCP client, which finishes signing in
            window.location.href = res.data.data.redirectUrl;
        } catch (e) {
            setError(formatAxiosError(e, t("mcpAuthorizeFailed")));
            setDecision(null);
        }
    }

    async function useDifferentAccount() {
        try {
            await api.post("/auth/logout");
        } catch (e) {
            console.error("Failed to log out before switching account", e);
        } finally {
            router.push(`/auth/login?redirect=${encodeURIComponent(pagePath)}`);
            router.refresh();
        }
    }

    return (
        <Card className="w-full max-w-md">
            <CardHeader className="border-b">
                <div className="flex flex-row items-center justify-center">
                    <BrandingLogo height={logoHeight} width={logoWidth} />
                </div>
                <div className="text-center space-y-1 pt-3">
                    <p className="text-muted-foreground">
                        {t("mcpAuthorizeTitle")}
                    </p>
                </div>
            </CardHeader>
            <CardContent className="pt-6 space-y-4">
                <UserProfileCard
                    identifier={userLabel}
                    description={t("mcpAuthorizeSignedInAs")}
                    onUseDifferentAccount={useDifferentAccount}
                    useDifferentAccountText={t(
                        "deviceLoginUseDifferentAccount"
                    )}
                />

                {error && (
                    <Alert variant="destructive">
                        <AlertDescription>{error}</AlertDescription>
                    </Alert>
                )}

                {request && (
                    <>
                        <div className="flex items-start gap-3 p-3 border rounded-md">
                            <Bot className="h-5 w-5 shrink-0 mt-0.5" />
                            <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium break-words">
                                    {clientName}
                                </p>
                                <p className="text-xs text-muted-foreground mt-1">
                                    {t("mcpAuthorizeWantsAccess")}
                                </p>
                                <p className="text-xs text-muted-foreground mt-1 break-all">
                                    {t("mcpAuthorizeRedirectHost", {
                                        host: request.redirectHost
                                    })}
                                </p>
                            </div>
                        </div>

                        {canApprove ? (
                            <>
                                {hasAdminOrgs ? (
                                    <div className="space-y-2">
                                        <p className="text-sm font-medium">
                                            {readOnly
                                                ? t("mcpAuthorizeOrgsReadOnly")
                                                : t("mcpAuthorizeOrgsFull")}
                                        </p>
                                        <ul className="space-y-1 pl-1">
                                            {request.adminOrgs.map((org) => (
                                                <li
                                                    key={org.orgId}
                                                    className="flex items-center gap-2 text-sm"
                                                >
                                                    <Building2 className="h-4 w-4 shrink-0 text-muted-foreground" />
                                                    <span className="break-all">
                                                        {org.name}
                                                    </span>
                                                </li>
                                            ))}
                                        </ul>
                                        <p className="text-xs text-muted-foreground">
                                            {t("mcpAuthorizeOrgsNote")}
                                        </p>
                                    </div>
                                ) : (
                                    <p className="text-sm text-muted-foreground">
                                        {t("mcpAuthorizeServerAdminOnly")}
                                    </p>
                                )}

                                <Form {...form}>
                                    <form
                                        onSubmit={form.handleSubmit(() =>
                                            decide("approve")
                                        )}
                                        id="mcp-authorize-form"
                                    >
                                        <FormField
                                            control={form.control}
                                            name="readOnly"
                                            render={({ field }) => (
                                                <FormItem>
                                                    <FormControl>
                                                        <CheckboxWithLabel
                                                            id="mcp-authorize-read-only"
                                                            label={t(
                                                                "mcpAuthorizeReadOnly"
                                                            )}
                                                            checked={
                                                                field.value
                                                            }
                                                            onCheckedChange={(
                                                                v
                                                            ) =>
                                                                field.onChange(
                                                                    v === true
                                                                )
                                                            }
                                                            disabled={
                                                                request.readOnlyRequested
                                                            }
                                                        />
                                                    </FormControl>
                                                    <FormDescription>
                                                        {request.readOnlyRequested
                                                            ? t(
                                                                  "mcpAuthorizeReadOnlyRequested"
                                                              )
                                                            : t(
                                                                  "mcpAuthorizeReadOnlyDescription"
                                                              )}
                                                    </FormDescription>
                                                </FormItem>
                                            )}
                                        />
                                        {request.serverAdmin && (
                                            <FormField
                                                control={form.control}
                                                name="serverAdmin"
                                                render={({ field }) => (
                                                    <FormItem className="mt-4">
                                                        <FormControl>
                                                            <CheckboxWithLabel
                                                                id="mcp-authorize-server-admin"
                                                                label={t(
                                                                    "mcpAuthorizeServerAdmin"
                                                                )}
                                                                checked={
                                                                    field.value
                                                                }
                                                                onCheckedChange={(
                                                                    v
                                                                ) =>
                                                                    field.onChange(
                                                                        v ===
                                                                            true
                                                                    )
                                                                }
                                                            />
                                                        </FormControl>
                                                        <FormDescription>
                                                            {t(
                                                                "mcpAuthorizeServerAdminDescription"
                                                            )}
                                                        </FormDescription>
                                                    </FormItem>
                                                )}
                                            />
                                        )}
                                    </form>
                                </Form>

                                {serverAdmin && (
                                    <div className="flex items-start gap-2 rounded-md border p-3 text-xs text-muted-foreground">
                                        <ShieldAlert className="h-4 w-4 shrink-0" />
                                        <span>
                                            {t(
                                                "mcpAuthorizeServerAdminWarning"
                                            )}
                                        </span>
                                    </div>
                                )}

                                <Alert variant="warning">
                                    <AlertDescription>
                                        {t("mcpAuthorizeTrustWarning")}
                                    </AlertDescription>
                                </Alert>
                            </>
                        ) : (
                            <Alert variant="destructive">
                                <AlertDescription>
                                    {t("mcpAuthorizeNotAdmin")}
                                </AlertDescription>
                            </Alert>
                        )}
                    </>
                )}
            </CardContent>

            {request && (
                <CardFooter className="gap-2">
                    <Button
                        variant="outline"
                        className="w-full"
                        onClick={() => decide("deny")}
                        disabled={decision !== null}
                        loading={decision === "deny"}
                    >
                        {t("mcpAuthorizeDeny")}
                    </Button>
                    {canApprove && (
                        <Button
                            type="submit"
                            form="mcp-authorize-form"
                            className="w-full"
                            disabled={decision !== null || !canAllow}
                            loading={decision === "approve"}
                        >
                            {t("mcpAuthorizeAllow")}
                        </Button>
                    )}
                </CardFooter>
            )}
        </Card>
    );
}
