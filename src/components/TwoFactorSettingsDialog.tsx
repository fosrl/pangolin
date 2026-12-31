"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import type { AxiosResponse } from "axios";
import { useTranslations } from "next-intl";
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
import { Button } from "@app/components/ui/button";
import { Input } from "@app/components/ui/input";
import {
    Form,
    FormControl,
    FormField,
    FormItem,
    FormLabel,
    FormMessage
} from "@app/components/ui/form";
import BackupCodes from "@app/components/BackupCodes";
import Disable2FaForm from "@app/components/Disable2FaForm";
import Enable2FaDialog from "@app/components/Enable2FaDialog";
import MfaChallengeForm from "@app/components/MfaChallengeForm";
import SecurityKeyForm from "@app/components/SecurityKeyForm";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { toast } from "@app/hooks/useToast";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import type { MfaInput, MfaRequiredResponse } from "@server/auth/mfa";
import type {
    GetMfaStatusResponse,
    RegenerateBackupCodesResponse,
    UpdateMfaResponse
} from "@server/routers/auth/mfa";

type TwoFactorSettingsDialogProps = {
    open: boolean;
    setOpen: (open: boolean) => void;
};

/** A change that needs the password, and a second factor if there is one. */
type Action =
    { kind: "securityKey"; enabled: boolean } | { kind: "backupCodes" };

type View = "list" | "password" | "mfa" | "backupCodes";

type SettingRowProps = {
    title: string;
    description: string;
    children: ReactNode;
};

function SettingRow({ title, description, children }: SettingRowProps) {
    return (
        <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
                <p className="text-sm font-medium">{title}</p>
                <p className="text-sm text-muted-foreground">{description}</p>
            </div>
            <div className="shrink-0">{children}</div>
        </div>
    );
}

export default function TwoFactorSettingsDialog({
    open,
    setOpen
}: TwoFactorSettingsDialogProps) {
    const t = useTranslations();
    const api = createApiClient(useEnvContext());

    const [status, setStatus] = useState<GetMfaStatusResponse | null>(null);
    const [view, setView] = useState<View>("list");
    const [action, setAction] = useState<Action | null>(null);
    const [mfaChallenge, setMfaChallenge] =
        useState<MfaRequiredResponse | null>(null);
    const [backupCodes, setBackupCodes] = useState<string[]>([]);
    const [loading, setLoading] = useState(false);
    // a dialog of its own that is shown in place of this one
    const [child, setChild] = useState<
        "enableTotp" | "disableTotp" | "securityKeys" | null
    >(null);

    const passwordSchema = z.object({
        password: z.string().min(1, { message: t("passwordRequired") })
    });
    const passwordForm = useForm<z.infer<typeof passwordSchema>>({
        resolver: zodResolver(passwordSchema),
        defaultValues: { password: "" }
    });

    function showError(e: unknown) {
        toast({
            variant: "destructive",
            title: t("mfaUpdateError"),
            description: formatAxiosError(e, t("mfaUpdateError"))
        });
    }

    async function loadStatus() {
        try {
            const res =
                await api.get<AxiosResponse<GetMfaStatusResponse>>("/auth/mfa");
            setStatus(res.data.data);
        } catch (e) {
            showError(e);
        }
    }

    useEffect(() => {
        if (open && !child) {
            void loadStatus();
        }
    }, [open, child]);

    function backToList() {
        setView("list");
        setAction(null);
        setMfaChallenge(null);
        setBackupCodes([]);
        passwordForm.reset();
    }

    function start(next: Action) {
        backToList();
        setAction(next);
        setView("password");
    }

    /** Shows new backup codes if there are any, and refreshes the list. */
    async function finish(codes?: string[]) {
        backToList();
        toast({ title: t("mfaUpdated") });
        if (codes?.length) {
            setBackupCodes(codes);
            setView("backupCodes");
        }
        await loadStatus();
    }

    async function run(mfa?: MfaInput) {
        if (!action) return;
        const body = { password: passwordForm.getValues().password, ...mfa };

        setLoading(true);
        try {
            let data:
                | MfaRequiredResponse
                | UpdateMfaResponse
                | RegenerateBackupCodesResponse;
            if (action.kind === "backupCodes") {
                data = (await api.post("/auth/mfa/backup-codes", body)).data
                    .data;
            } else {
                data = (
                    await api.post("/auth/mfa/security-key", {
                        ...body,
                        enabled: action.enabled
                    })
                ).data.data;
            }

            if ("codeRequested" in data) {
                setMfaChallenge(data);
                setView("mfa");
                return;
            }
            await finish(data.backupCodes);
        } catch (e) {
            showError(e);
        } finally {
            setLoading(false);
        }
    }

    const securityKeyActive =
        !!status?.securityKeyMfaEnabled && status.securityKeyCount > 0;
    const anyActive = !!status && (status.totpEnabled || securityKeyActive);

    const descriptions: Record<View, string> = {
        list: t("mfaSettingsDescription"),
        password: t("mfaPasswordDescription"),
        mfa: t("mfaConfirmDescription"),
        backupCodes: t("mfaBackupCodesDescription")
    };

    function closeChild(isOpen: boolean) {
        if (!isOpen) setChild(null);
    }

    return (
        <>
            <Enable2FaDialog
                open={open && child === "enableTotp"}
                setOpen={closeChild}
            />
            <Disable2FaForm
                open={open && child === "disableTotp"}
                setOpen={closeChild}
            />
            <SecurityKeyForm
                open={open && child === "securityKeys"}
                setOpen={closeChild}
            />

            <Credenza
                open={open && !child}
                onOpenChange={(isOpen) => {
                    setOpen(isOpen);
                    if (!isOpen) backToList();
                }}
            >
                <CredenzaContent>
                    <CredenzaHeader>
                        <CredenzaTitle>
                            {view === "backupCodes"
                                ? t("mfaBackupCodes")
                                : t("twoFactorAuthentication")}
                        </CredenzaTitle>
                        <CredenzaDescription>
                            {descriptions[view]}
                        </CredenzaDescription>
                    </CredenzaHeader>
                    <CredenzaBody>
                        {view === "list" && status && (
                            <div className="space-y-6">
                                <SettingRow
                                    title={t("mfaTotp")}
                                    description={t("mfaTotpDescription")}
                                >
                                    <Button
                                        variant="outline"
                                        onClick={() =>
                                            setChild(
                                                status.totpEnabled
                                                    ? "disableTotp"
                                                    : "enableTotp"
                                            )
                                        }
                                    >
                                        {status.totpEnabled
                                            ? t("mfaTurnOff")
                                            : t("mfaTurnOn")}
                                    </Button>
                                </SettingRow>

                                <SettingRow
                                    title={t("mfaSecurityKeys")}
                                    description={
                                        status.securityKeyCount > 0
                                            ? t("mfaSecurityKeysDescription")
                                            : t("mfaSecurityKeysNone")
                                    }
                                >
                                    {status.securityKeyCount > 0 ? (
                                        <Button
                                            variant="outline"
                                            onClick={() =>
                                                start({
                                                    kind: "securityKey",
                                                    enabled: !securityKeyActive
                                                })
                                            }
                                        >
                                            {securityKeyActive
                                                ? t("mfaTurnOff")
                                                : t("mfaTurnOn")}
                                        </Button>
                                    ) : (
                                        <Button
                                            variant="outline"
                                            onClick={() =>
                                                setChild("securityKeys")
                                            }
                                        >
                                            {t("securityKeyAdd")}
                                        </Button>
                                    )}
                                </SettingRow>

                                {anyActive && (
                                    <SettingRow
                                        title={t("mfaBackupCodes")}
                                        description={t(
                                            "mfaBackupCodesRemaining",
                                            {
                                                count: status.backupCodesRemaining
                                            }
                                        )}
                                    >
                                        <Button
                                            variant="outline"
                                            onClick={() =>
                                                start({ kind: "backupCodes" })
                                            }
                                        >
                                            {t("mfaBackupCodesRegenerate")}
                                        </Button>
                                    </SettingRow>
                                )}
                            </div>
                        )}

                        {view === "password" && (
                            <Form {...passwordForm}>
                                <form
                                    id="mfa-password-form"
                                    onSubmit={passwordForm.handleSubmit(() =>
                                        run()
                                    )}
                                    className="space-y-4"
                                >
                                    <FormField
                                        control={passwordForm.control}
                                        name="password"
                                        render={({ field }) => (
                                            <FormItem>
                                                <FormLabel>
                                                    {t("password")}
                                                </FormLabel>
                                                <FormControl>
                                                    <Input
                                                        type="password"
                                                        autoComplete="current-password"
                                                        {...field}
                                                    />
                                                </FormControl>
                                                <FormMessage />
                                            </FormItem>
                                        )}
                                    />
                                </form>
                            </Form>
                        )}

                        {view === "mfa" && mfaChallenge && (
                            <MfaChallengeForm
                                key={mfaChallenge.mfaToken}
                                challenge={mfaChallenge}
                                onSubmit={run}
                                onBack={() => setView("password")}
                                loading={loading}
                            />
                        )}

                        {view === "backupCodes" && (
                            <BackupCodes codes={backupCodes} />
                        )}
                    </CredenzaBody>
                    <CredenzaFooter>
                        {view === "list" ? (
                            <CredenzaClose asChild>
                                <Button variant="outline">{t("close")}</Button>
                            </CredenzaClose>
                        ) : (
                            <Button
                                variant="outline"
                                onClick={backToList}
                                disabled={loading}
                            >
                                {view === "backupCodes"
                                    ? t("continue")
                                    : t("cancel")}
                            </Button>
                        )}
                        {view === "password" && (
                            <Button
                                type="submit"
                                form="mfa-password-form"
                                loading={loading}
                                disabled={loading}
                            >
                                {t("continue")}
                            </Button>
                        )}
                    </CredenzaFooter>
                </CredenzaContent>
            </Credenza>
        </>
    );
}
