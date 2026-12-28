"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@app/components/ui/button";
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
import { Badge } from "@app/components/ui/badge";
import { Timestamp } from "@app/components/Timestamp";
import { DataTable, ExtendedColumnDef } from "@app/components/ui/data-table";
import { createApiClient, formatAxiosError } from "@app/lib/api";
import { useEnvContext } from "@app/hooks/useEnvContext";
import { useUserContext } from "@app/hooks/useUserContext";
import { toast } from "@app/hooks/useToast";
import type { ListUserMcpGrantsResponse } from "@server/routers/mcpOAuth";
import type { ResponseT } from "@server/types/Response";

type ConnectedAgentsDialogProps = {
    open: boolean;
    setOpen: (val: boolean) => void;
};

type Grant = ListUserMcpGrantsResponse["grants"][number];

/**
 * The AI agents the user allowed to connect to the MCP server, from their
 * profile menu. Revoking one ends its access right away; it has to sign in
 * again to come back.
 */
export default function ConnectedAgentsDialog({
    open,
    setOpen
}: ConnectedAgentsDialogProps) {
    const t = useTranslations();
    const { env } = useEnvContext();
    const api = createApiClient({ env });
    const { user } = useUserContext();

    const [grants, setGrants] = useState<Grant[]>([]);
    const [loading, setLoading] = useState(false);
    const [revoking, setRevoking] = useState<string | null>(null);

    async function fetchGrants() {
        setLoading(true);
        try {
            const res = await api.get<ResponseT<ListUserMcpGrantsResponse>>(
                `/user/${user?.userId}/mcp-grants`
            );
            setGrants(res.data.data?.grants ?? []);
        } catch (error) {
            toast({
                variant: "destructive",
                title: t("connectedAgentsLoadError"),
                description: formatAxiosError(
                    error,
                    t("connectedAgentsLoadError")
                )
            });
        } finally {
            setLoading(false);
        }
    }

    useEffect(() => {
        if (open) void fetchGrants();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    async function revoke(grantId: string) {
        setRevoking(grantId);
        try {
            await api.delete(`/user/${user?.userId}/mcp-grant/${grantId}`);
            setGrants((prev) => prev.filter((g) => g.grantId !== grantId));
            toast({
                title: t("connectedAgentsRevoked"),
                description: t("connectedAgentsRevokedDescription")
            });
        } catch (error) {
            toast({
                variant: "destructive",
                title: t("connectedAgentsRevokeError"),
                description: formatAxiosError(
                    error,
                    t("connectedAgentsRevokeError")
                )
            });
        } finally {
            setRevoking(null);
        }
    }

    const columns: ExtendedColumnDef<Grant>[] = useMemo(
        () => [
            {
                id: "name",
                enableHiding: false,
                friendlyName: t("name"),
                accessorFn: (grant) =>
                    grant.clientName || t("connectedAgentsUnnamed"),
                header: () => <span className="px-3">{t("name")}</span>,
                cell: ({ row }) => (
                    <span>
                        {row.original.clientName || t("connectedAgentsUnnamed")}
                    </span>
                )
            },
            {
                id: "access",
                friendlyName: t("connectedAgentsAccess"),
                enableGlobalFilter: false,
                header: () => (
                    <span className="px-3">{t("connectedAgentsAccess")}</span>
                ),
                cell: ({ row }) => (
                    <div className="flex flex-wrap items-center gap-1">
                        <Badge variant="secondary">
                            {row.original.readOnly
                                ? t("connectedAgentsReadOnly")
                                : t("connectedAgentsFullAccess")}
                        </Badge>
                        {row.original.serverAdmin && (
                            <Badge variant="secondary">
                                {t("connectedAgentsServerAdmin")}
                            </Badge>
                        )}
                    </div>
                )
            },
            {
                accessorKey: "createdAt",
                friendlyName: t("connectedAgentsConnected"),
                enableGlobalFilter: false,
                header: () => (
                    <span className="px-3">
                        {t("connectedAgentsConnected")}
                    </span>
                ),
                cell: ({ row }) => (
                    <Timestamp value={row.original.createdAt} unit="s" />
                )
            },
            {
                accessorKey: "lastUsedAt",
                friendlyName: t("connectedAgentsLastUsed"),
                enableGlobalFilter: false,
                header: () => (
                    <span className="px-3">{t("connectedAgentsLastUsed")}</span>
                ),
                cell: ({ row }) =>
                    row.original.lastUsedAt ? (
                        <Timestamp value={row.original.lastUsedAt} unit="s" />
                    ) : (
                        "-"
                    )
            },
            {
                id: "actions",
                enableHiding: false,
                enableGlobalFilter: false,
                header: () => null,
                cell: ({ row }) => (
                    <div className="flex justify-end">
                        <Button
                            variant="outline"
                            size="sm"
                            loading={revoking === row.original.grantId}
                            disabled={revoking !== null}
                            onClick={() => revoke(row.original.grantId)}
                        >
                            {t("connectedAgentsRevoke")}
                        </Button>
                    </div>
                )
            }
        ],
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [t, revoking]
    );

    return (
        <Credenza
            open={open}
            onOpenChange={(val) => {
                setOpen(val);
                if (!val) setGrants([]);
            }}
        >
            <CredenzaContent className="max-w-3xl">
                <CredenzaHeader>
                    <CredenzaTitle>{t("connectedAgents")}</CredenzaTitle>
                    <CredenzaDescription>
                        {t("connectedAgentsDescription")}
                    </CredenzaDescription>
                </CredenzaHeader>
                <CredenzaBody>
                    {loading ? (
                        <div className="flex items-center justify-center py-8">
                            <Loader2 className="h-6 w-6 animate-spin" />
                        </div>
                    ) : grants.length === 0 ? (
                        <p className="py-8 text-center text-sm text-muted-foreground">
                            {t("connectedAgentsEmpty")}
                        </p>
                    ) : (
                        <DataTable
                            columns={columns}
                            data={grants}
                            searchPlaceholder={t("connectedAgentsSearch")}
                            stickyRightColumn="actions"
                            getRowId={(grant) => grant.grantId}
                        />
                    )}
                </CredenzaBody>
                <CredenzaFooter>
                    <CredenzaClose asChild>
                        <Button variant="outline">{t("close")}</Button>
                    </CredenzaClose>
                </CredenzaFooter>
            </CredenzaContent>
        </Credenza>
    );
}
