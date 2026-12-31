"use client";

import {
    TIMESTAMP_PLACEHOLDER,
    TimestampInText
} from "@app/components/Timestamp";
import { useState, useEffect } from "react";
import { useTranslations } from "next-intl";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { createApiClient } from "@app/lib/api";
import { formatAxiosError } from "@app/lib/api";
import { toast } from "@app/hooks/useToast";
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
import { Alert, AlertDescription } from "@app/components/ui/alert";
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
import { startRegistration } from "@simplewebauthn/browser";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { Card, CardContent } from "@app/components/ui/card";
import { Badge } from "@app/components/ui/badge";
import { Loader2, KeyRound, Trash2, Plus, Shield, Info } from "lucide-react";
import { cn } from "@app/lib/cn";
import { CheckboxWithLabel } from "@app/components/ui/checkbox";
import BackupCodes from "@app/components/BackupCodes";
import MfaChallengeForm from "@app/components/MfaChallengeForm";
import { getSecurityKeyErrorMessage } from "@app/lib/securityKeyError";
import type { MfaInput, MfaRequiredResponse } from "@server/auth/mfa";
import type { RegisterSecurityKeyResponse } from "@server/routers/auth/securityKey";
import type { GetMfaStatusResponse } from "@server/routers/auth/mfa";
import type { AxiosResponse } from "axios";

type SecurityKeyFormProps = {
    open: boolean;
    setOpen: (open: boolean) => void;
};

type SecurityKey = {
    credentialId: string;
    name: string;
    lastUsed: string;
};

type DeleteSecurityKeyData = {
    credentialId: string;
    name: string;
};

type RegisterFormValues = {
    name: string;
    password: string;
    useAsSecondFactor: boolean;
};

type DeleteFormValues = {
    password: string;
};

type FieldProps = {
    field: {
        value: string;
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
        onBlur: () => void;
        name: string;
        ref: React.Ref<HTMLInputElement>;
    };
};

export default function SecurityKeyForm({
    open,
    setOpen
}: SecurityKeyFormProps) {
    const t = useTranslations();
    const { env } = useEnvContext();
    const api = createApiClient({ env });
    const [securityKeys, setSecurityKeys] = useState<SecurityKey[]>([]);
    const [isRegistering, setIsRegistering] = useState(false);
    const [dialogState, setDialogState] = useState<
        | "list"
        | "register"
        | "register2fa"
        | "backupCodes"
        | "delete"
        | "delete2fa"
    >("list");
    const [selectedSecurityKey, setSelectedSecurityKey] =
        useState<DeleteSecurityKeyData | null>(null);
    const [deleteInProgress, setDeleteInProgress] = useState(false);
    const [mfaChallenge, setMfaChallenge] =
        useState<MfaRequiredResponse | null>(null);
    const [backupCodes, setBackupCodes] = useState<string[]>([]);
    // only asked while a key isn't already required after the password
    const [askSecondFactor, setAskSecondFactor] = useState(false);

    useEffect(() => {
        if (open) {
            loadSecurityKeys();
            loadMfaStatus();
        }
    }, [open]);

    const registerSchema = z.object({
        name: z.string().min(1, { message: t("securityKeyNameRequired") }),
        password: z.string().min(1, { message: t("passwordRequired") }),
        useAsSecondFactor: z.boolean()
    });

    const deleteSchema = z.object({
        password: z.string().min(1, { message: t("passwordRequired") })
    });

    const registerForm = useForm({
        resolver: zodResolver(registerSchema),
        defaultValues: {
            name: "",
            password: "",
            useAsSecondFactor: false
        }
    });

    const deleteForm = useForm({
        resolver: zodResolver(deleteSchema),
        defaultValues: {
            password: ""
        }
    });

    const loadSecurityKeys = async () => {
        try {
            const response = await api.get("/auth/security-key/list");
            setSecurityKeys(response.data.data);
        } catch (error) {
            toast({
                variant: "destructive",
                description: formatAxiosError(error, t("securityKeyLoadError"))
            });
        }
    };

    const loadMfaStatus = async () => {
        try {
            const response =
                await api.get<AxiosResponse<GetMfaStatusResponse>>("/auth/mfa");
            const { securityKeyMfaEnabled, securityKeyCount } =
                response.data.data;
            // on for new accounts, off for ones that existed before the setting
            registerForm.setValue("useAsSecondFactor", securityKeyMfaEnabled);
            setAskSecondFactor(
                !securityKeyMfaEnabled || securityKeyCount === 0
            );
        } catch (error) {
            // the server keeps the current setting when it isn't asked
            console.error("Failed to load two-factor settings:", error);
            setAskSecondFactor(false);
        }
    };

    const handleRegisterSecurityKey = async (
        values: RegisterFormValues,
        mfa?: MfaInput
    ) => {
        // Check browser compatibility first
        if (!window.PublicKeyCredential) {
            toast({
                variant: "destructive",
                description: t("securityKeyBrowserNotSupported")
            });
            return;
        }

        setIsRegistering(true);
        try {
            const startRes = await api.post(
                "/auth/security-key/register/start",
                { name: values.name, password: values.password, ...mfa }
            );

            if (startRes.data.data?.codeRequested) {
                setMfaChallenge(startRes.data.data);
                setDialogState("register2fa");
                return;
            }

            let credential;
            try {
                credential = await startRegistration({
                    optionsJSON: startRes.data.data
                });
            } catch (error) {
                console.error("Security key registration error:", error);
                toast({
                    variant: "destructive",
                    description: getSecurityKeyErrorMessage(error, t)
                });
                // the second factor was used up, so go through it again
                setDialogState("register");
                return;
            }

            const verifyRes = await api.post<
                AxiosResponse<RegisterSecurityKeyResponse>
            >("/auth/security-key/register/verify", {
                credential,
                useAsSecondFactor: askSecondFactor
                    ? values.useAsSecondFactor
                    : undefined
            });
            const result = verifyRes.data.data;

            toast({
                title: t("securityKeyRegisterSuccess"),
                // the backup codes step says it too
                description:
                    result.usedAsSecondFactor && !result.backupCodes
                        ? t("securityKeyRegisteredAsSecondFactor")
                        : undefined
            });

            registerForm.reset();
            setMfaChallenge(null);
            if (result.backupCodes) {
                setBackupCodes(result.backupCodes);
                setDialogState("backupCodes");
            } else {
                setDialogState("list");
            }
            await Promise.all([loadSecurityKeys(), loadMfaStatus()]);
        } catch (error) {
            console.error("Security key registration error:", error);
            toast({
                variant: "destructive",
                description: formatAxiosError(
                    error,
                    t("securityKeyRegisterError")
                )
            });
        } finally {
            setIsRegistering(false);
        }
    };

    const handleDeleteSecurityKey = async (
        values: DeleteFormValues,
        mfa?: MfaInput
    ) => {
        if (!selectedSecurityKey) return;

        try {
            setDeleteInProgress(true);
            const response = await api.delete(
                `/auth/security-key/${encodeURIComponent(selectedSecurityKey.credentialId)}`,
                { data: { password: values.password, ...mfa } }
            );

            if (response.data.data?.codeRequested) {
                setMfaChallenge(response.data.data);
                setDialogState("delete2fa");
                return;
            }

            toast({
                description: t("securityKeyRemoveSuccess")
            });

            deleteForm.reset();
            setSelectedSecurityKey(null);
            setMfaChallenge(null);
            setDialogState("list");
            await loadSecurityKeys();
        } catch (error) {
            toast({
                variant: "destructive",
                description: formatAxiosError(
                    error,
                    t("securityKeyRemoveError")
                )
            });
        } finally {
            setDeleteInProgress(false);
        }
    };

    const onOpenChange = (open: boolean) => {
        if (open) {
            loadSecurityKeys();
        } else {
            registerForm.reset();
            deleteForm.reset();
            setSelectedSecurityKey(null);
            setDialogState("list");
            setMfaChallenge(null);
            setBackupCodes([]);
        }
        setOpen(open);
    };

    return (
        <>
            <Credenza open={open} onOpenChange={onOpenChange}>
                <CredenzaContent>
                    {dialogState === "list" && (
                        <>
                            <CredenzaHeader>
                                <CredenzaTitle className="flex items-center gap-2">
                                    {t("securityKeyManage")}
                                </CredenzaTitle>
                                <CredenzaDescription>
                                    {t("securityKeyDescription")}
                                </CredenzaDescription>
                            </CredenzaHeader>
                            <CredenzaBody>
                                <div className="space-y-4">
                                    <div className="flex items-center justify-between">
                                        <h3 className="text-sm font-medium text-muted-foreground">
                                            {t("securityKeyList")}
                                        </h3>
                                        <Button
                                            onClick={() =>
                                                setDialogState("register")
                                            }
                                            className="gap-2"
                                        >
                                            <Plus className="h-4 w-4" />
                                            {t("securityKeyAdd")}
                                        </Button>
                                    </div>

                                    {securityKeys.length > 0 ? (
                                        <div className="space-y-2">
                                            {securityKeys.map((securityKey) => (
                                                <Card
                                                    key={
                                                        securityKey.credentialId
                                                    }
                                                >
                                                    <CardContent className="flex items-center justify-between p-4">
                                                        <div className="flex items-center gap-3">
                                                            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-secondary">
                                                                <KeyRound className="h-4 w-4 text-secondary-foreground" />
                                                            </div>
                                                            <div>
                                                                <p className="font-medium">
                                                                    {
                                                                        securityKey.name
                                                                    }
                                                                </p>
                                                                <p className="text-xs text-muted-foreground">
                                                                    <TimestampInText
                                                                        text={t(
                                                                            "securityKeyLastUsed",
                                                                            {
                                                                                date: TIMESTAMP_PLACEHOLDER
                                                                            }
                                                                        )}
                                                                        value={
                                                                            securityKey.lastUsed
                                                                        }
                                                                    />
                                                                </p>
                                                            </div>
                                                        </div>
                                                        <Button
                                                            className="h-8 w-8 p-0 text-white hover:text-white/80"
                                                            onClick={() => {
                                                                setSelectedSecurityKey(
                                                                    {
                                                                        credentialId:
                                                                            securityKey.credentialId,
                                                                        name: securityKey.name
                                                                    }
                                                                );
                                                                setDialogState(
                                                                    "delete"
                                                                );
                                                            }}
                                                        >
                                                            <Trash2 className="h-4 w-4" />
                                                        </Button>
                                                    </CardContent>
                                                </Card>
                                            ))}
                                        </div>
                                    ) : (
                                        <div className="flex flex-col items-center justify-center py-8 text-center">
                                            <Shield className="mb-2 h-12 w-12 text-muted-foreground" />
                                            <p className="text-sm text-muted-foreground">
                                                {t(
                                                    "securityKeyNoKeysRegistered"
                                                )}
                                            </p>
                                            <p className="text-xs text-muted-foreground">
                                                {t(
                                                    "securityKeyNoKeysDescription"
                                                )}
                                            </p>
                                        </div>
                                    )}

                                    {securityKeys.length === 1 && (
                                        <Alert variant="default">
                                            <Info className="h-4 w-4" />
                                            <AlertDescription>
                                                {t("securityKeyRecommendation")}
                                            </AlertDescription>
                                        </Alert>
                                    )}
                                </div>
                            </CredenzaBody>
                        </>
                    )}

                    {dialogState === "register" && (
                        <>
                            <CredenzaHeader>
                                <CredenzaTitle>
                                    {t("securityKeyRegisterTitle")}
                                </CredenzaTitle>
                                <CredenzaDescription>
                                    {t("securityKeyRegisterDescription")}
                                </CredenzaDescription>
                            </CredenzaHeader>
                            <CredenzaBody>
                                <Form {...registerForm}>
                                    <form
                                        onSubmit={registerForm.handleSubmit(
                                            (values) =>
                                                handleRegisterSecurityKey(
                                                    values
                                                )
                                        )}
                                        className="space-y-4"
                                        id="form"
                                    >
                                        <FormField
                                            control={registerForm.control}
                                            name="name"
                                            render={({ field }: FieldProps) => (
                                                <FormItem>
                                                    <FormLabel>
                                                        {t(
                                                            "securityKeyNameLabel"
                                                        )}
                                                    </FormLabel>
                                                    <FormControl>
                                                        <Input
                                                            {...field}
                                                            disabled={
                                                                isRegistering
                                                            }
                                                        />
                                                    </FormControl>
                                                    <FormMessage />
                                                </FormItem>
                                            )}
                                        />
                                        <FormField
                                            control={registerForm.control}
                                            name="password"
                                            render={({ field }: FieldProps) => (
                                                <FormItem>
                                                    <FormLabel>
                                                        {t("password")}
                                                    </FormLabel>
                                                    <FormControl>
                                                        <Input
                                                            {...field}
                                                            type="password"
                                                            disabled={
                                                                isRegistering
                                                            }
                                                        />
                                                    </FormControl>
                                                    <FormMessage />
                                                </FormItem>
                                            )}
                                        />
                                        {askSecondFactor && (
                                            <FormField
                                                control={registerForm.control}
                                                name="useAsSecondFactor"
                                                render={({ field }) => (
                                                    <FormItem>
                                                        <FormControl>
                                                            <CheckboxWithLabel
                                                                id="use-as-second-factor"
                                                                label={t(
                                                                    "securityKeyUseAsSecondFactor"
                                                                )}
                                                                checked={
                                                                    field.value
                                                                }
                                                                onCheckedChange={(
                                                                    checked
                                                                ) =>
                                                                    field.onChange(
                                                                        checked ===
                                                                            true
                                                                    )
                                                                }
                                                                disabled={
                                                                    isRegistering
                                                                }
                                                            />
                                                        </FormControl>
                                                        <FormDescription className="pl-6">
                                                            {t(
                                                                "securityKeyUseAsSecondFactorDescription"
                                                            )}
                                                        </FormDescription>
                                                    </FormItem>
                                                )}
                                            />
                                        )}
                                    </form>
                                </Form>
                            </CredenzaBody>
                            <CredenzaFooter>
                                <CredenzaClose asChild>
                                    <Button
                                        variant="outline"
                                        onClick={() => {
                                            registerForm.reset();
                                            setDialogState("list");
                                        }}
                                        disabled={isRegistering}
                                    >
                                        {t("cancel")}
                                    </Button>
                                </CredenzaClose>
                                <Button
                                    type="submit"
                                    form="form"
                                    disabled={isRegistering}
                                    className={cn(
                                        "min-w-[100px]",
                                        isRegistering &&
                                            "cursor-not-allowed opacity-50"
                                    )}
                                    loading={isRegistering}
                                >
                                    {t("securityKeyRegister")}
                                </Button>
                            </CredenzaFooter>
                        </>
                    )}

                    {dialogState === "register2fa" && mfaChallenge && (
                        <>
                            <CredenzaHeader>
                                <CredenzaTitle>
                                    {t("securityKeyTwoFactorRequired")}
                                </CredenzaTitle>
                                <CredenzaDescription>
                                    {t("mfaConfirmDescription")}
                                </CredenzaDescription>
                            </CredenzaHeader>
                            <CredenzaBody>
                                <MfaChallengeForm
                                    key={mfaChallenge.mfaToken}
                                    challenge={mfaChallenge}
                                    onSubmit={(mfa) =>
                                        handleRegisterSecurityKey(
                                            registerForm.getValues(),
                                            mfa
                                        )
                                    }
                                    onBack={() => setDialogState("register")}
                                    loading={isRegistering}
                                />
                            </CredenzaBody>
                        </>
                    )}

                    {dialogState === "backupCodes" && (
                        <>
                            <CredenzaHeader>
                                <CredenzaTitle>
                                    {t("mfaBackupCodes")}
                                </CredenzaTitle>
                                <CredenzaDescription>
                                    {t("securityKeyRegisteredAsSecondFactor")}
                                </CredenzaDescription>
                            </CredenzaHeader>
                            <CredenzaBody>
                                <BackupCodes codes={backupCodes} />
                            </CredenzaBody>
                            <CredenzaFooter>
                                <Button
                                    onClick={() => {
                                        setBackupCodes([]);
                                        setDialogState("list");
                                    }}
                                >
                                    {t("continue")}
                                </Button>
                            </CredenzaFooter>
                        </>
                    )}

                    {dialogState === "delete" && (
                        <>
                            <CredenzaHeader>
                                <CredenzaTitle className="flex items-center gap-2">
                                    {t("securityKeyRemoveTitle")}
                                </CredenzaTitle>
                                <CredenzaDescription>
                                    {t("securityKeyRemoveDescription", {
                                        name: selectedSecurityKey!.name!
                                    })}
                                </CredenzaDescription>
                            </CredenzaHeader>
                            <CredenzaBody>
                                <Form {...deleteForm}>
                                    <form
                                        onSubmit={deleteForm.handleSubmit(
                                            (values) =>
                                                handleDeleteSecurityKey(values)
                                        )}
                                        className="space-y-4"
                                        id="delete-form"
                                    >
                                        <FormField
                                            control={deleteForm.control}
                                            name="password"
                                            render={({ field }) => (
                                                <FormItem>
                                                    <FormLabel>
                                                        {t("password")}
                                                    </FormLabel>
                                                    <FormControl>
                                                        <Input
                                                            {...field}
                                                            type="password"
                                                            disabled={
                                                                deleteInProgress
                                                            }
                                                        />
                                                    </FormControl>
                                                    <FormMessage />
                                                </FormItem>
                                            )}
                                        />
                                    </form>
                                </Form>
                            </CredenzaBody>
                            <CredenzaFooter>
                                <CredenzaClose asChild>
                                    <Button
                                        variant="outline"
                                        onClick={() => {
                                            deleteForm.reset();
                                            setSelectedSecurityKey(null);
                                            setDialogState("list");
                                        }}
                                        disabled={deleteInProgress}
                                    >
                                        {t("cancel")}
                                    </Button>
                                </CredenzaClose>
                                <Button
                                    type="submit"
                                    form="delete-form"
                                    className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                    disabled={deleteInProgress}
                                    loading={deleteInProgress}
                                >
                                    {t("securityKeyRemove")}
                                </Button>
                            </CredenzaFooter>
                        </>
                    )}

                    {dialogState === "delete2fa" && mfaChallenge && (
                        <>
                            <CredenzaHeader>
                                <CredenzaTitle>
                                    {t("securityKeyTwoFactorRequired")}
                                </CredenzaTitle>
                                <CredenzaDescription>
                                    {t("mfaConfirmDescription")}
                                </CredenzaDescription>
                            </CredenzaHeader>
                            <CredenzaBody>
                                <MfaChallengeForm
                                    key={mfaChallenge.mfaToken}
                                    challenge={mfaChallenge}
                                    onSubmit={(mfa) =>
                                        handleDeleteSecurityKey(
                                            deleteForm.getValues(),
                                            mfa
                                        )
                                    }
                                    onBack={() => setDialogState("delete")}
                                    loading={deleteInProgress}
                                />
                            </CredenzaBody>
                        </>
                    )}
                </CredenzaContent>
            </Credenza>
        </>
    );
}
