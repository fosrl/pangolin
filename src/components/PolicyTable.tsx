"use client";

import { PolicyDataTable } from "@app/components/PolicyDataTable";
import { Button } from "@app/components/ui/button";
import { ExtendedColumnDef } from "@app/components/ui/data-table";
import { ArrowUpDown } from "lucide-react";
import { useTranslations } from "next-intl";

export interface PolicyRow {
    orgId: string;
    roleMapping?: string | null;
    orgMapping?: string | null;
    createMissingRoles?: boolean;
    syncRoleMapping?: string | null;
    syncOrgMapping?: string | null;
    syncCreateMissingRoles?: boolean;
    mappingsLinked?: boolean;
}

interface Props {
    policies: PolicyRow[];
    onDelete: (orgId: string) => void;
    onAdd: () => void;
    onEdit: (policy: PolicyRow) => void;
}

export default function PolicyTable({
    policies,
    onDelete,
    onAdd,
    onEdit
}: Props) {
    const t = useTranslations();
    const columns: ExtendedColumnDef<PolicyRow>[] = [
        {
            accessorKey: "orgId",
            enableHiding: false,
            friendlyName: t("orgId"),
            header: ({ column }) => {
                return (
                    <Button
                        variant="ghost"
                        onClick={() =>
                            column.toggleSorting(column.getIsSorted() === "asc")
                        }
                    >
                        {t("orgId")}
                        <ArrowUpDown className="ml-2 h-4 w-4" />
                    </Button>
                );
            }
        },
        {
            id: "actions",
            enableHiding: false,
            header: () => <span className="p-3"></span>,
            cell: ({ row }) => {
                const policy = row.original;
                return (
                    <div className="flex items-center gap-2 justify-end">
                        <Button
                            variant={"outline"}
                            onClick={() => onEdit(policy)}
                        >
                            {t("edit")}
                        </Button>
                        <Button
                            variant="outline"
                            onClick={() => onDelete(policy.orgId)}
                        >
                            {t("delete")}
                        </Button>
                    </div>
                );
            }
        }
    ];

    return <PolicyDataTable columns={columns} data={policies} onAdd={onAdd} />;
}
