"use client";

import { Button } from "@app/components/ui/button";
import { Switch } from "@app/components/ui/switch";
import { cn } from "@app/lib/cn";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

export type ToggleCardRowProps = {
    id: string;
    title: string;
    description: string;
    /** Shown in place of the description while the row is on. */
    summary: string;
    active: boolean;
    onConfigure: () => void;
    /** Without it the row has no switch and is always on. */
    onToggle?: (active: boolean) => void;
    /** Extra controls after the Edit button, e.g. a delete button. */
    actions?: ReactNode;
    disabled?: boolean;
    configureDisabled?: boolean;
};

/**
 * A bordered row with a title and description on the left, and a switch with
 * an Edit button (once it is on) on the right. Clicking the row turns it on,
 * or opens its settings when it already is.
 */
export function ToggleCardRow({
    id,
    title,
    description,
    summary,
    active,
    onConfigure,
    onToggle,
    actions,
    disabled,
    configureDisabled = disabled
}: ToggleCardRowProps) {
    const t = useTranslations();
    const canEdit = active && !configureDisabled;
    const canEnable = !active && !disabled && !!onToggle;
    const isRowInteractive = canEdit || canEnable;

    const handleRowClick = () => {
        if (canEdit) {
            onConfigure();
            return;
        }
        if (canEnable) {
            onToggle?.(true);
        }
    };

    return (
        <div
            className={cn(
                "flex items-center gap-3 rounded-md border border-input p-3 min-w-0",
                disabled && "opacity-60",
                isRowInteractive && "cursor-pointer hover:bg-muted/50"
            )}
            onClick={isRowInteractive ? handleRowClick : undefined}
            onKeyDown={
                isRowInteractive
                    ? (e) => {
                          if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              handleRowClick();
                          }
                      }
                    : undefined
            }
            role={isRowInteractive ? "button" : undefined}
            tabIndex={isRowInteractive ? 0 : undefined}
        >
            <div className="flex flex-1 min-w-0 flex-col gap-0.5">
                <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">{title}</span>
                </div>
                <p className="truncate text-sm text-muted-foreground">
                    {active ? summary : description}
                </p>
            </div>
            <div
                className="flex shrink-0 items-center gap-2"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
            >
                {active && (
                    <Button
                        type="button"
                        variant="text"
                        size="sm"
                        className="h-auto px-0"
                        disabled={configureDisabled}
                        onClick={onConfigure}
                    >
                        {t("edit")}
                    </Button>
                )}
                {actions}
                {onToggle && (
                    <Switch
                        id={`${id}-toggle`}
                        checked={active}
                        disabled={disabled}
                        onCheckedChange={onToggle}
                    />
                )}
            </div>
        </div>
    );
}
