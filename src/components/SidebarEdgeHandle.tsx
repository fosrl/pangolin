"use client";

import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { cn } from "@app/lib/cn";

/**
 * The thin bar on a sidebar's edge: the left sidebar's collapse button and
 * the assistant panel's resize handle look the same. Position it with
 * className (e.g. "absolute -right-2.5 top-1/2 -translate-y-1/2").
 */
export const SidebarEdgeHandle = forwardRef<
    HTMLButtonElement,
    ComponentPropsWithoutRef<"button">
>(function SidebarEdgeHandle({ className, ...props }, ref) {
    return (
        <button
            ref={ref}
            type="button"
            className={cn(
                "group z-1 flex h-8 w-2 cursor-pointer items-center justify-center rounded-full transition-all duration-200 ease-in-out hover:scale-110",
                className
            )}
            {...props}
        >
            <div className="h-4 w-0.5 bg-current opacity-30 transition-opacity duration-200 group-hover:opacity-100" />
        </button>
    );
});
