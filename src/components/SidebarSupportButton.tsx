"use client";

import { useState } from "react";
import { MessageCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import {
    Popover,
    PopoverContent,
    PopoverTrigger
} from "@app/components/ui/popover";
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger
} from "@app/components/ui/tooltip";
import { Button } from "@app/components/ui/button";
import { SupportEmailForm } from "@app/components/SupportEmailForm";

type SidebarSupportButtonProps = {
    isCollapsed: boolean;
};

/** "Message Support" email form; used on Pangolin Cloud when the AI assistant is off */
export function SidebarSupportButton({
    isCollapsed
}: SidebarSupportButtonProps) {
    const [isOpen, setIsOpen] = useState(false);
    const t = useTranslations();

    return (
        <Popover open={isOpen} onOpenChange={setIsOpen}>
            {isCollapsed ? (
                <TooltipProvider>
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <PopoverTrigger asChild>
                                <Button
                                    size="icon"
                                    className="w-8 h-8"
                                    variant="outline"
                                >
                                    <MessageCircle className="h-4 w-4" />
                                </Button>
                            </PopoverTrigger>
                        </TooltipTrigger>
                        <TooltipContent side="right" sideOffset={8}>
                            <p>{t("messageSupport")}</p>
                        </TooltipContent>
                    </Tooltip>
                </TooltipProvider>
            ) : (
                <PopoverTrigger asChild>
                    <Button
                        variant="outline"
                        className="w-full justify-center gap-2"
                    >
                        <MessageCircle className="h-4 w-4" />
                        {t("messageSupport")}
                    </Button>
                </PopoverTrigger>
            )}
            <PopoverContent className="w-96" align="start">
                <SupportEmailForm onCancel={() => setIsOpen(false)} />
            </PopoverContent>
        </Popover>
    );
}
