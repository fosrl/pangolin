"use client";

import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useTranslations } from "next-intl";
import { startAuthentication } from "@simplewebauthn/browser";
import { REGEXP_ONLY_DIGITS_AND_CHARS } from "input-otp";
import { FingerprintIcon, KeyRound, Smartphone } from "lucide-react";
import { ActionList, type ActionListOption } from "@app/components/ActionList";
import { Button } from "@app/components/ui/button";
import {
    Form,
    FormControl,
    FormField,
    FormItem,
    FormLabel,
    FormMessage
} from "@app/components/ui/form";
import {
    InputOTP,
    InputOTPGroup,
    InputOTPSlot
} from "@app/components/ui/input-otp";
import { Alert, AlertDescription } from "@app/components/ui/alert";
import { mfaSecurityKeyProxy } from "@app/actions/server";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { cn } from "@app/lib/cn";
import { handOffMfaToDashboard } from "@app/hooks/useMfaHandoff";
import { isDashboardHost } from "@app/lib/dashboardHost";
import { getSecurityKeyErrorMessage } from "@app/lib/securityKeyError";
import type {
    MfaInput,
    MfaMethod,
    MfaRequiredResponse
} from "@server/auth/mfa";

const CODE_INPUT_ID = "mfa-otp-code";

type MfaChallengeFormProps = {
    challenge: MfaRequiredResponse;
    /** Sends the second factor with the request that asked for it. */
    onSubmit: (input: MfaInput) => void | Promise<void>;
    onBack?: () => void;
    backText?: string;
    error?: string | null;
    loading?: boolean;
    /** For password managers. */
    username?: string;
    /** Open the security key prompt right away. */
    autoStartSecurityKey?: boolean;
};

export default function MfaChallengeForm({
    challenge,
    onSubmit,
    onBack,
    backText,
    error,
    loading = false,
    username,
    autoStartSecurityKey = false
}: MfaChallengeFormProps) {
    const t = useTranslations();
    const { env } = useEnvContext();
    const { mfaToken, mfaMethods } = challenge;

    const [method, setMethod] = useState<MfaMethod | undefined>(mfaMethods[0]);
    const [picking, setPicking] = useState(false);
    const [localError, setLocalError] = useState<string | null>(null);
    const [waiting, setWaiting] = useState(false);
    const autoStarted = useRef(false);

    const schema = z.object({
        code: z.string().length(6, { message: t("pincodeInvalid") })
    });
    const form = useForm<z.infer<typeof schema>>({
        resolver: zodResolver(schema),
        defaultValues: { code: "" }
    });

    const busy = loading || waiting;
    const shownError = localError ?? error;

    const descriptions: Record<MfaMethod, string> = {
        securityKey: t("mfaSecurityKeyPrompt"),
        totp: t("otpAuthDescription"),
        backupCode: t("mfaBackupCodePrompt")
    };
    const options: Record<
        MfaMethod,
        Omit<ActionListOption<MfaMethod>, "id">
    > = {
        securityKey: {
            title: t("mfaPickSecurityKey"),
            description: t("mfaPickSecurityKeyDescription"),
            icon: <FingerprintIcon />
        },
        totp: {
            title: t("mfaTotp"),
            description: t("mfaPickTotpDescription"),
            icon: <Smartphone />
        },
        backupCode: {
            title: t("mfaPickBackupCode"),
            description: t("mfaPickBackupCodeDescription"),
            icon: <KeyRound />
        }
    };

    async function runSecurityKey({ auto = false } = {}) {
        setLocalError(null);
        setWaiting(true);

        if (!isDashboardHost(env.app.dashboardUrl)) {
            handOffMfaToDashboard(env.app.dashboardUrl, mfaToken);
            return;
        }

        try {
            const res = await mfaSecurityKeyProxy(mfaToken);
            if (res.error || !res.data) {
                setLocalError(res.message);
                return;
            }
            const mfaCredential = await startAuthentication({
                optionsJSON: res.data
            });
            await onSubmit({ mfaToken, mfaCredential });
        } catch (e: any) {
            // some browsers only open the prompt after a click
            if (!(auto && e?.name === "NotAllowedError")) {
                setLocalError(getSecurityKeyErrorMessage(e, t));
            }
        } finally {
            setWaiting(false);
        }
    }

    useEffect(() => {
        if (
            autoStartSecurityKey &&
            !autoStarted.current &&
            mfaMethods.includes("securityKey")
        ) {
            autoStarted.current = true;
            void runSecurityKey({ auto: true });
        }
    }, []);

    async function submitCode({ code }: z.infer<typeof schema>) {
        setLocalError(null);
        await onSubmit({ mfaToken, code });
        form.reset();
    }

    /** Picking a method starts it, so it doesn't take a second click. */
    function pick(next: MfaMethod) {
        setPicking(false);
        setMethod(next);
        setLocalError(null);
        form.reset();
        if (next === "securityKey") {
            void runSecurityKey();
        }
    }

    const showCodeInput = method === "totp" || method === "backupCode";

    if (picking) {
        return (
            <div className="space-y-4">
                <div className="text-center">
                    <h3 className="text-lg font-medium">{t("otpAuth")}</h3>
                    <p className="text-sm text-muted-foreground">
                        {t("mfaPickDescription")}
                    </p>
                </div>
                <ActionList
                    options={mfaMethods.map((id) => ({ id, ...options[id] }))}
                    onSelect={pick}
                />
                <Button
                    type="button"
                    className="w-full"
                    variant="ghost"
                    onClick={() => setPicking(false)}
                >
                    {t("back")}
                </Button>
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <div className="text-center">
                <h3 className="text-lg font-medium">{t("otpAuth")}</h3>
                <p className="text-sm text-muted-foreground">
                    {method ? descriptions[method] : t("mfaNoMethods")}
                </p>
            </div>

            {showCodeInput && (
                <Form {...form}>
                    <form
                        onSubmit={form.handleSubmit(submitCode)}
                        // sits as close to the buttons below as they do to
                        // each other, unless an error is in between
                        className={cn("space-y-4", !shownError && "mb-2")}
                    >
                        {username && (
                            <input
                                type="text"
                                name="username"
                                autoComplete="username"
                                value={username}
                                readOnly
                                tabIndex={-1}
                                aria-hidden="true"
                                className="sr-only"
                            />
                        )}
                        <FormField
                            control={form.control}
                            name="code"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel
                                        htmlFor={CODE_INPUT_ID}
                                        className="sr-only"
                                    >
                                        {t("otpAuth")}
                                    </FormLabel>
                                    <FormControl>
                                        <div className="flex justify-center">
                                            <InputOTP
                                                key={method}
                                                id={CODE_INPUT_ID}
                                                maxLength={6}
                                                {...field}
                                                autoComplete="one-time-code"
                                                inputMode="text"
                                                autoFocus
                                                pattern={
                                                    REGEXP_ONLY_DIGITS_AND_CHARS
                                                }
                                                onChange={(value: string) => {
                                                    field.onChange(value);
                                                    if (value.length === 6) {
                                                        form.handleSubmit(
                                                            submitCode
                                                        )();
                                                    }
                                                }}
                                            >
                                                <InputOTPGroup>
                                                    <InputOTPSlot index={0} />
                                                    <InputOTPSlot index={1} />
                                                    <InputOTPSlot index={2} />
                                                    <InputOTPSlot index={3} />
                                                    <InputOTPSlot index={4} />
                                                    <InputOTPSlot index={5} />
                                                </InputOTPGroup>
                                            </InputOTP>
                                        </div>
                                    </FormControl>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />
                        <Button
                            type="submit"
                            className="w-full"
                            loading={loading}
                            disabled={busy}
                        >
                            {t("otpAuthSubmit")}
                        </Button>
                    </form>
                </Form>
            )}

            {shownError && (
                <Alert variant="destructive">
                    <AlertDescription>{shownError}</AlertDescription>
                </Alert>
            )}

            <div className="space-y-2">
                {method === "securityKey" && (
                    <Button
                        type="button"
                        className="w-full"
                        onClick={() => runSecurityKey()}
                        loading={busy}
                        disabled={busy}
                    >
                        <FingerprintIcon className="w-4 h-4 mr-2" />
                        {t("securityKeyLogin")}
                    </Button>
                )}
                {mfaMethods.length > 1 && (
                    <Button
                        type="button"
                        className="w-full"
                        variant="outline"
                        onClick={() => {
                            setPicking(true);
                            setLocalError(null);
                        }}
                        disabled={busy}
                    >
                        {t("mfaUseAnother")}
                    </Button>
                )}
                {onBack && (
                    <Button
                        type="button"
                        className="w-full"
                        variant="ghost"
                        onClick={onBack}
                        disabled={busy}
                    >
                        {backText ?? t("back")}
                    </Button>
                )}
            </div>
        </div>
    );
}
