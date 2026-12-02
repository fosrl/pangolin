"use client";

import { Switch } from "@app/components/ui/switch";
import { cn } from "@app/lib/cn";
import type { ReactNode } from "react";

/**
 * An option that can be switched on or off, with its settings shown under it
 * while on. Same card look as `StrategySelect`, but several can be on at once.
 */
export function ToggleOptionCard({
    id,
    title,
    description,
    checked,
    onCheckedChange,
    disabled = false,
    children
}: {
    id: string;
    title: string;
    description?: ReactNode;
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    disabled?: boolean;
    /** The option's settings, shown while it's on. */
    children?: ReactNode;
}) {
    return (
        <div
            data-state={checked ? "checked" : "unchecked"}
            className={cn(
                "rounded-lg border transition-colors",
                checked ? "border-primary bg-primary/10" : "border-input",
                disabled && "opacity-50"
            )}
        >
            <div className="flex items-start gap-3 p-4">
                <Switch
                    id={id}
                    checked={checked}
                    onCheckedChange={onCheckedChange}
                    disabled={disabled}
                    className="mt-0.5"
                />
                <div className="flex-1 space-y-0.5">
                    <label
                        htmlFor={id}
                        className={cn(
                            "font-medium",
                            disabled ? "cursor-not-allowed" : "cursor-pointer",
                            checked && "text-primary"
                        )}
                    >
                        {title}
                    </label>
                    {description && (
                        <div className="text-sm text-muted-foreground">
                            {description}
                        </div>
                    )}
                </div>
            </div>
            {checked && children && (
                <div className="space-y-4 px-4 pb-4">{children}</div>
            )}
        </div>
    );
}
