"use client";

import { Button } from "@app/components/ui/button";
import {
    Command,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList
} from "@app/components/ui/command";
import { FormControl } from "@app/components/ui/form";
import { Input } from "@app/components/ui/input";
import {
    Popover,
    PopoverContent,
    PopoverTrigger
} from "@app/components/ui/popover";
import { cn } from "@app/lib/cn";
import {
    findKnownOsVersion,
    formatMinOsVersion,
    KNOWN_OS_VERSIONS,
    parseTypedOsVersion
} from "@app/lib/osVersions";
import type { PosturePlatform } from "@server/lib/devicePostureChecks";
import { CheckIcon, ChevronsUpDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";

const OTHER = "other";

/**
 * Picks a minimum version from an operating system's known releases, or any
 * other version typed by hand. Use inside a FormItem. A hand-typed value is
 * passed on as is: check and convert it with parseTypedOsVersion.
 */
export function OsVersionSelect({
    platform,
    value,
    onChange,
    example
}: {
    platform: PosturePlatform;
    /** null means any version */
    value: string | null;
    onChange: (value: string | null) => void;
    example: string;
}) {
    const t = useTranslations();
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState("");

    const query = search.trim().toLowerCase();
    const matches = KNOWN_OS_VERSIONS[platform].filter((known) =>
        `${known.title} ${known.version}`.toLowerCase().includes(query)
    );
    const known = value === null ? null : findKnownOsVersion(platform, value);
    // stays on while typing, even when the text matches a known release
    const [other, setOther] = useState(value !== null && !known);
    const selected = other ? OTHER : (known?.version ?? null);

    // a version typed in the search box that isn't a known release
    const typed = parseTypedOsVersion(platform, search);
    const typedOther =
        typed && !findKnownOsVersion(platform, typed) ? typed : null;

    function select(choice: string | null) {
        setOther(choice === OTHER);
        onChange(choice === OTHER ? (typedOther ?? "") : choice);
        setSearch("");
        setOpen(false);
    }

    function item(version: string | null, title: string, detail?: string) {
        return (
            <CommandItem
                key={version ?? "any"}
                value={version ?? "any"}
                onSelect={() => select(version)}
            >
                <CheckIcon
                    className={cn(
                        "mr-2 h-4 w-4 shrink-0",
                        version === selected ? "opacity-100" : "opacity-0"
                    )}
                />
                <span className="min-w-0 flex-1 truncate">{title}</span>
                {detail && (
                    <span className="text-muted-foreground text-xs">
                        {detail}
                    </span>
                )}
            </CommandItem>
        );
    }

    return (
        <>
            <Popover
                modal
                open={open}
                onOpenChange={(next) => {
                    setOpen(next);
                    if (!next) setSearch("");
                }}
            >
                <PopoverTrigger asChild>
                    <FormControl>
                        <Button
                            type="button"
                            variant="outline"
                            role="combobox"
                            aria-expanded={open}
                            className={cn(
                                "h-9 w-full justify-between font-normal",
                                value === null && "text-muted-foreground"
                            )}
                        >
                            <span className="truncate text-left">
                                {other
                                    ? t("devicePostureVersionOther")
                                    : value
                                      ? formatMinOsVersion(platform, value)
                                      : t("devicePostureAnyVersion")}
                            </span>
                            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                        </Button>
                    </FormControl>
                </PopoverTrigger>
                <PopoverContent
                    className="w-[var(--radix-popover-trigger-width)] p-0"
                    align="start"
                >
                    <Command shouldFilter={false}>
                        <CommandInput
                            placeholder={t("devicePostureVersionSearch")}
                            value={search}
                            onValueChange={setSearch}
                        />
                        <CommandList>
                            <CommandGroup>
                                {!query &&
                                    item(null, t("devicePostureAnyVersion"))}
                                {matches.map((known) =>
                                    item(
                                        known.version,
                                        known.title,
                                        platform === "windows"
                                            ? known.version
                                            : undefined
                                    )
                                )}
                                {item(
                                    OTHER,
                                    typedOther
                                        ? t("devicePostureVersionUse", {
                                              version: typedOther
                                          })
                                        : t("devicePostureVersionOther")
                                )}
                            </CommandGroup>
                        </CommandList>
                    </Command>
                </PopoverContent>
            </Popover>
            {other && (
                <Input
                    autoFocus
                    value={value ?? ""}
                    onChange={(e) => onChange(e.target.value)}
                    placeholder={example}
                    aria-label={t("devicePostureVersionNumber")}
                />
            )}
        </>
    );
}
