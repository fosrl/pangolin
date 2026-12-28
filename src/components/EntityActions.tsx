"use client";

import ActionMenuItems, {
    type EntityAction
} from "@app/components/ActionMenuItems";
import { Button } from "@app/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger
} from "@app/components/ui/dropdown-menu";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";

type EntityActionButtonsProps = {
    actions: EntityAction[];
};

/**
 * An object's actions on its own page: `primary` actions as buttons, the
 * rest under an "Actions" dropdown.
 */
export function EntityActionButtons({ actions }: EntityActionButtonsProps) {
    const t = useTranslations();
    const primaryActions = actions.filter((a) => a.primary);
    const menuActions = actions.filter((a) => !a.primary);

    return (
        <>
            {primaryActions.map((action) =>
                action.href ? (
                    <Link key={action.key} href={action.href}>
                        <Button variant="outline">{action.label}</Button>
                    </Link>
                ) : (
                    <Button
                        key={action.key}
                        variant="outline"
                        onClick={action.onSelect}
                    >
                        {action.label}
                    </Button>
                )
            )}
            {menuActions.length > 0 && (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button variant="outline">
                            {t("actions")}
                            <ChevronDown className="ml-2 h-4 w-4" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <ActionMenuItems actions={menuActions} />
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
        </>
    );
}

type InfoCardActionsLayoutProps = {
    children: React.ReactNode;
    actions: React.ReactNode;
};

/**
 * Lays out an info card's content with the object's actions aligned right.
 * Put it inside the card's `AlertDescription`.
 */
export function InfoCardActionsLayout({
    children,
    actions
}: InfoCardActionsLayoutProps) {
    return (
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div className="min-w-0 flex-1">{children}</div>
            <div className="flex flex-wrap items-center gap-2 md:shrink-0">
                {actions}
            </div>
        </div>
    );
}
