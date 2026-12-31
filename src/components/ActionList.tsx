"use client";

import { ReactNode } from "react";
import { ChevronRight } from "lucide-react";

export type ActionListOption<TValue extends string> = {
    id: TValue;
    title: string;
    description: string;
    icon: ReactNode;
};

type ActionListProps<TValue extends string> = {
    options: ReadonlyArray<ActionListOption<TValue>>;
    onSelect: (value: TValue) => void;
    disabled?: boolean;
};

/**
 * Options that act as soon as they are clicked. Use `StrategySelect` when the
 * choice is part of a form instead.
 */
export function ActionList<TValue extends string>({
    options,
    onSelect,
    disabled
}: ActionListProps<TValue>) {
    return (
        <ul className="space-y-2">
            {options.map((option) => (
                <li key={option.id}>
                    <button
                        type="button"
                        onClick={() => onSelect(option.id)}
                        disabled={disabled}
                        className="flex w-full cursor-pointer items-center gap-3 rounded-lg border border-input p-4 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                    >
                        <span
                            aria-hidden="true"
                            className="shrink-0 [&_svg]:size-5"
                        >
                            {option.icon}
                        </span>
                        <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium">
                                {option.title}
                            </span>
                            <span className="block text-sm text-muted-foreground">
                                {option.description}
                            </span>
                        </span>
                        <ChevronRight
                            aria-hidden="true"
                            className="size-4 shrink-0 text-muted-foreground"
                        />
                    </button>
                </li>
            ))}
        </ul>
    );
}
