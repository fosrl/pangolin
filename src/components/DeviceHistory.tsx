"use client";

import {
    SettingsSection,
    SettingsSectionBody,
    SettingsSectionDescription,
    SettingsSectionHeader,
    SettingsSectionTitle
} from "@app/components/Settings";
import { Timestamp } from "@app/components/Timestamp";
import { Button } from "@app/components/ui/button";
import {
    Table,
    TableBody,
    TableCell,
    TableContainer,
    TableHead,
    TableHeader,
    TableRow
} from "@app/components/ui/table";
import { clientQueries } from "@app/lib/queries";
import type { GetClientHistoryResponse } from "@server/routers/client";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";

const PAGE_SIZE = 10;

type Change = GetClientHistoryResponse["history"][number]["changes"][number];

/** How a device's details and security posture changed over time. */
export function DeviceHistory({ clientId }: { clientId: number }) {
    const t = useTranslations();
    const [page, setPage] = useState(1);
    const { data, isPending, isError, isFetching } = useQuery(
        clientQueries.history({ clientId, page, pageSize: PAGE_SIZE })
    );
    const pageCount = Math.ceil((data?.pagination.total ?? 0) / PAGE_SIZE);

    function label(field: Change["field"]): string {
        return field === "arch" ? t("architecture") : t(field);
    }

    function format(value: Change["from"]): string {
        if (typeof value === "boolean") return value ? t("yes") : t("no");
        return value || t("deviceHistoryEmpty");
    }

    return (
        <SettingsSection>
            <SettingsSectionHeader>
                <SettingsSectionTitle>
                    {t("deviceHistory")}
                </SettingsSectionTitle>
                <SettingsSectionDescription>
                    {t("deviceHistoryDescription")}
                </SettingsSectionDescription>
            </SettingsSectionHeader>
            <SettingsSectionBody>
                {!data || data.history.length === 0 ? (
                    <div className="text-muted-foreground">
                        {isPending
                            ? t("loading")
                            : isError
                              ? t("deviceHistoryError")
                              : t("noData")}
                    </div>
                ) : (
                    <TableContainer>
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead className="w-64 px-3">
                                        {t("deviceHistoryReported")}
                                    </TableHead>
                                    <TableHead className="px-3">
                                        {t("deviceHistoryChange")}
                                    </TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {data.history.map((entry) => (
                                    <TableRow key={entry.snapshotId}>
                                        <TableCell className="align-top">
                                            <Timestamp
                                                value={entry.collectedAt}
                                                unit="s"
                                                display="absolute"
                                            />
                                        </TableCell>
                                        <TableCell className="whitespace-normal">
                                            {entry.earliest
                                                ? t("deviceHistoryEarliest")
                                                : entry.changes.map((c) => (
                                                      <div key={c.field}>
                                                          {t(
                                                              "deviceHistoryChanged",
                                                              {
                                                                  field: label(
                                                                      c.field
                                                                  ),
                                                                  from: format(
                                                                      c.from
                                                                  ),
                                                                  to: format(
                                                                      c.to
                                                                  )
                                                              }
                                                          )}
                                                      </div>
                                                  ))}
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </TableContainer>
                )}
                {pageCount > 1 && (
                    <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
                        <span className="mr-2">
                            {t("paginator", { current: page, last: pageCount })}
                        </span>
                        <Button
                            type="button"
                            variant="outline"
                            className="h-8 w-8 p-0"
                            disabled={page <= 1 || isFetching}
                            onClick={() => setPage(page - 1)}
                            aria-label={t("paginatorToPrevious")}
                        >
                            <ChevronLeft className="h-4 w-4" />
                        </Button>
                        <Button
                            type="button"
                            variant="outline"
                            className="h-8 w-8 p-0"
                            disabled={page >= pageCount || isFetching}
                            onClick={() => setPage(page + 1)}
                            aria-label={t("paginatorToNext")}
                        >
                            <ChevronRight className="h-4 w-4" />
                        </Button>
                    </div>
                )}
            </SettingsSectionBody>
        </SettingsSection>
    );
}
