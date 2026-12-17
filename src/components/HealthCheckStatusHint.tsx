"use client";

import {
    Tooltip,
    TooltipContent,
    TooltipTrigger
} from "@app/components/ui/tooltip";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

export type HealthCheckHintFields = {
    hcEnabled?: boolean | null;
    hcHealth?: string | null;
    hcLastError?: string | null;
    hcLastCheckedAt?: number | null;
    hcMode?: string | null;
    hcHostname?: string | null;
    hcPort?: number | null;
    hcPath?: string | null;
    hcScheme?: string | null;
    hcMethod?: string | null;
    hcStatus?: number | null;
    hcInterval?: number | null;
    hcUnhealthyInterval?: number | null;
    hcTimeout?: number | null;
};

function formatHintTarget(fields: HealthCheckHintFields): string | null {
    if (!fields.hcHostname) {
        return null;
    }
    const mode = fields.hcMode ?? "http";
    if (mode === "http") {
        const method = fields.hcMethod ?? "GET";
        const scheme = fields.hcScheme ?? "http";
        const port = fields.hcPort ? `:${fields.hcPort}` : "";
        const path = fields.hcPath ?? "/";
        return `${method} ${scheme}://${fields.hcHostname}${port}${path}`;
    }
    return fields.hcPort
        ? `${fields.hcHostname}:${fields.hcPort}`
        : fields.hcHostname;
}

export default function HealthCheckStatusHint({
    fields,
    children
}: {
    fields: HealthCheckHintFields;
    children: ReactNode;
}) {
    const t = useTranslations();
    const health = fields.hcHealth ?? "unknown";

    if (health === "healthy") {
        return <>{children}</>;
    }

    const lines: string[] = [];

    if (fields.hcEnabled === false) {
        lines.push(t("healthCheckDisabledStateDescription"));
    } else {
        if (fields.hcLastError) {
            lines.push(fields.hcLastError);
        }
        const target = formatHintTarget(fields);
        if (target) {
            lines.push(target);
        }
        if ((fields.hcMode ?? "http") === "http" && fields.hcStatus != null) {
            lines.push(
                t("healthCheckExpectedStatusHint", { status: fields.hcStatus })
            );
        }
        const interval =
            health === "unhealthy"
                ? (fields.hcUnhealthyInterval ?? fields.hcInterval)
                : fields.hcInterval;
        if (interval != null) {
            lines.push(t("healthCheckIntervalHint", { seconds: interval }));
        }
        if (fields.hcTimeout != null) {
            lines.push(
                t("healthCheckTimeoutHint", { seconds: fields.hcTimeout })
            );
        }
        if (fields.hcLastCheckedAt != null) {
            lines.push(
                t("healthCheckLastCheckedHint", {
                    time: new Date(
                        fields.hcLastCheckedAt * 1000
                    ).toLocaleString()
                })
            );
        }
        if (health === "unknown") {
            lines.push(t("healthCheckNoResultHint"));
        }
    }

    if (lines.length === 0) {
        return <>{children}</>;
    }

    return (
        <Tooltip>
            <TooltipTrigger asChild>{children}</TooltipTrigger>
            <TooltipContent
                side="top"
                className="max-w-[280px] space-y-1 text-left"
            >
                {lines.map((line, i) => (
                    <div key={i} className="break-words">
                        {line}
                    </div>
                ))}
            </TooltipContent>
        </Tooltip>
    );
}
