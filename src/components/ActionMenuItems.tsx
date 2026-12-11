"use client";

import {
    DropdownMenuItem,
    DropdownMenuSeparator
} from "@app/components/ui/dropdown-menu";
import Link from "next/link";
import { Fragment } from "react";

/**
 * An action on one object (site, client, resource, ...). The same list is
 * shown in the object's table row menu and on its page (see EntityActions).
 */
export type EntityAction = {
    key: string;
    label: string;
    /** On the object's page, show as its own button instead of under "Actions". */
    primary?: boolean;
    destructive?: boolean;
    /** Starts a new group in menus. */
    separatorBefore?: boolean;
} & (
    { href: string; onSelect?: never } | { onSelect: () => void; href?: never }
);

type ActionMenuItemsProps = {
    actions: EntityAction[];
};

/** Renders actions as items inside a `DropdownMenuContent`. */
export default function ActionMenuItems({ actions }: ActionMenuItemsProps) {
    return (
        <>
            {actions.map((action, i) => {
                const label = action.destructive ? (
                    <span className="text-red-500">{action.label}</span>
                ) : (
                    action.label
                );
                return (
                    <Fragment key={action.key}>
                        {action.separatorBefore && i > 0 && (
                            <DropdownMenuSeparator />
                        )}
                        {action.href ? (
                            <Link className="block w-full" href={action.href}>
                                <DropdownMenuItem>{label}</DropdownMenuItem>
                            </Link>
                        ) : (
                            <DropdownMenuItem onClick={action.onSelect}>
                                {label}
                            </DropdownMenuItem>
                        )}
                    </Fragment>
                );
            })}
        </>
    );
}
