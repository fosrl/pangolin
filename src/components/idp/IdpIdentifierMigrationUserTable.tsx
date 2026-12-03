"use client";

import IdpIdentifierMigrationUserDetail from "@app/components/idp/IdpIdentifierMigrationUserDetail";
import { Badge } from "@app/components/ui/badge";
import { Button } from "@app/components/ui/button";
import { Input } from "@app/components/ui/input";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue
} from "@app/components/ui/select";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow
} from "@app/components/ui/table";
import type {
    IdpIdentifierMigrationUser,
    IdpIdentifierMigrationUserStatus
} from "@app/lib/queries";
import { cn } from "@app/lib/cn";
import { ChevronRight, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { Fragment, useState } from "react";

const STATUS_LABEL_KEYS: Record<IdpIdentifierMigrationUserStatus, string> = {
    migrate: "idpIdentifierMigrationStatusMigrate",
    notFound: "idpIdentifierMigrationStatusNotFound",
    ambiguous: "idpIdentifierMigrationStatusAmbiguous",
    duplicate: "idpIdentifierMigrationStatusDuplicate",
    taken: "idpIdentifierMigrationStatusTaken"
};

type ResultFilter = "all" | "migrate" | "notFound" | "duplicate" | "other";

const FILTERS: { value: ResultFilter; labelKey: string }[] = [
    { value: "all", labelKey: "idpIdentifierMigrationFilterAll" },
    { value: "migrate", labelKey: "idpIdentifierMigrationStatusMigrate" },
    { value: "notFound", labelKey: "idpIdentifierMigrationStatusNotFound" },
    { value: "duplicate", labelKey: "idpIdentifierMigrationFilterDuplicate" },
    { value: "other", labelKey: "idpIdentifierMigrationFilterOther" }
];

function matchesFilter(
    status: IdpIdentifierMigrationUserStatus,
    filter: ResultFilter
): boolean {
    switch (filter) {
        case "all":
            return true;
        case "other":
            return status === "ambiguous" || status === "taken";
        default:
            return status === filter;
    }
}

function matchesSearch(user: IdpIdentifierMigrationUser, query: string) {
    return [user.name, user.email, user.username].some((value) =>
        value?.toLowerCase().includes(query)
    );
}

// rows rendered at once, search or filter to reach the others
const MAX_RENDERED_ROWS = 200;

/**
 * The accounts of the identifier migration preview. A row expands to show what
 * happens to the account and why. The first account needing attention starts
 * expanded.
 */
export default function IdpIdentifierMigrationUserTable({
    users
}: {
    users: IdpIdentifierMigrationUser[];
}) {
    const t = useTranslations();
    const [search, setSearch] = useState("");
    const [filter, setFilter] = useState<ResultFilter>("all");
    const [expandedId, setExpandedId] = useState<string | null>(
        () => users.find((u) => u.status !== "migrate")?.userId ?? null
    );

    const query = search.trim().toLowerCase();
    const filtered = users.filter(
        (u) =>
            matchesFilter(u.status, filter) &&
            (!query || matchesSearch(u, query))
    );
    const rendered = filtered.slice(0, MAX_RENDERED_ROWS);
    const filterCounts = Object.fromEntries(
        FILTERS.map((f) => [
            f.value,
            users.filter((u) => matchesFilter(u.status, f.value)).length
        ])
    ) as Record<ResultFilter, number>;

    return (
        <div className="space-y-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="relative sm:w-80">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder={t("idpIdentifierMigrationSearch")}
                        aria-label={t("idpIdentifierMigrationSearch")}
                        className="pl-8"
                    />
                </div>
                <Select
                    value={filter}
                    onValueChange={(value) => setFilter(value as ResultFilter)}
                >
                    <SelectTrigger
                        className="sm:w-40 sm:shrink-0"
                        aria-label={t("idpIdentifierMigrationColumnResult")}
                    >
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {FILTERS.map((f) => (
                            <SelectItem key={f.value} value={f.value}>
                                {`${t(f.labelKey)} (${filterCounts[f.value]})`}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>

            {filtered.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                    {t("idpIdentifierMigrationNoMatches")}
                </p>
            ) : (
                <div className="max-h-[28rem] overflow-auto rounded-md border">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead className="w-0 px-3" />
                                <TableHead className="px-3">
                                    {t("idpIdentifierMigrationColumnUser")}
                                </TableHead>
                                <TableHead className="px-3">
                                    {t("idpIdentifierMigrationColumnResult")}
                                </TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {rendered.map((user) => {
                                const expanded = expandedId === user.userId;
                                const toggle = () =>
                                    setExpandedId(
                                        expanded ? null : user.userId
                                    );
                                return (
                                    <Fragment key={user.userId}>
                                        <TableRow
                                            className="cursor-pointer"
                                            onClick={toggle}
                                        >
                                            <TableCell className="w-0 pr-0">
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    className="size-6"
                                                    aria-expanded={expanded}
                                                    aria-label={
                                                        expanded
                                                            ? t(
                                                                  "idpIdentifierMigrationHideDetails"
                                                              )
                                                            : t(
                                                                  "idpIdentifierMigrationShowDetails"
                                                              )
                                                    }
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        toggle();
                                                    }}
                                                >
                                                    <ChevronRight
                                                        className={cn(
                                                            "size-4 transition-transform",
                                                            expanded &&
                                                                "rotate-90"
                                                        )}
                                                    />
                                                </Button>
                                            </TableCell>
                                            <TableCell>
                                                <div className="font-medium">
                                                    {user.name ??
                                                        user.email ??
                                                        user.username}
                                                </div>
                                                {user.name && (
                                                    <div className="text-xs text-muted-foreground">
                                                        {user.email ??
                                                            user.username}
                                                    </div>
                                                )}
                                            </TableCell>
                                            <TableCell>
                                                <Badge
                                                    variant={
                                                        user.status ===
                                                        "migrate"
                                                            ? "green"
                                                            : "yellow"
                                                    }
                                                >
                                                    {t(
                                                        STATUS_LABEL_KEYS[
                                                            user.status
                                                        ]
                                                    )}
                                                </Badge>
                                            </TableCell>
                                        </TableRow>
                                        {expanded && (
                                            <TableRow className="hover:bg-transparent">
                                                <TableCell
                                                    colSpan={3}
                                                    className="bg-muted/30 px-4 py-4"
                                                >
                                                    <IdpIdentifierMigrationUserDetail
                                                        user={user}
                                                    />
                                                </TableCell>
                                            </TableRow>
                                        )}
                                    </Fragment>
                                );
                            })}
                        </TableBody>
                    </Table>
                </div>
            )}

            {filtered.length > MAX_RENDERED_ROWS && (
                <p className="text-sm text-muted-foreground">
                    {t("idpIdentifierMigrationRenderCap", {
                        count: MAX_RENDERED_ROWS
                    })}
                </p>
            )}
        </div>
    );
}
