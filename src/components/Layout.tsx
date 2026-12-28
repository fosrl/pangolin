import React from "react";
import { cn } from "@app/lib/cn";
import { ListUserOrgsResponse } from "@server/routers/org";
import { Env } from "@app/lib/types/env";
import {
    orgLangingNavItems,
    type CommandBarNavSection,
    type SidebarNavSection
} from "@app/app/navigation";
import type { SidebarNavItem } from "@app/components/SidebarNav";
import { LayoutSidebar } from "@app/components/LayoutSidebar";
import EnvProvider from "@app/providers/EnvProvider";
import { pullEnv } from "@app/lib/pullEnv";
import { LayoutHeader } from "@app/components/LayoutHeader";
import { LayoutMobileMenu } from "@app/components/LayoutMobileMenu";
import { cookies } from "next/headers";
import { CommandPaletteProvider } from "./command-palette/CommandPalette";
import { RemountOnAiChange } from "@app/components/RemountOnAiChange";

interface LayoutProps {
    children: React.ReactNode;
    orgId?: string;
    orgs?: ListUserOrgsResponse["orgs"];
    navItems?: SidebarNavSection[];
    commandNavItems?: CommandBarNavSection[];
    showSidebar?: boolean;
    showHeader?: boolean;
    showTopBar?: boolean;
    defaultSidebarCollapsed?: boolean;
    launcherMode?: boolean;
    showViewAsAdmin?: boolean;
    env?: Env;
}

export async function Layout({
    children,
    orgId,
    orgs,
    navItems = [],
    commandNavItems = [],
    showSidebar = true,
    showHeader = true,
    showTopBar = true,
    defaultSidebarCollapsed = false,
    launcherMode = false,
    showViewAsAdmin = false,
    env
}: LayoutProps) {
    // Every layout that renders this shell has validated the session
    // server-side, so the shell re-provisions the full env its clients
    // need (version badge, product updates, maxmind gates, api client
    // port fallback). The root layout's sanitized provider stays in
    // place for every page outside the shell.
    const shellEnv = pullEnv();

    const allCookies = await cookies();
    const sidebarStateCookie = allCookies.get("pangolin-sidebar-state")?.value;

    const initialSidebarCollapsed =
        sidebarStateCookie === "collapsed" ||
        (sidebarStateCookie !== "expanded" && defaultSidebarCollapsed);

    const launcherNavItems: SidebarNavItem[] = launcherMode
        ? orgLangingNavItems(env)
        : [];

    return (
        <CommandPaletteProvider
            orgId={orgId}
            orgs={orgs}
            navItems={commandNavItems}
        >
            <EnvProvider env={shellEnv}>
                {/* `dashboard-shell`: makes room for the Ask Pangolin AI panel (globals.css) */}
                <div className="dashboard-shell flex h-screen-safe overflow-hidden">
                    {/* Desktop Sidebar */}
                    {showSidebar && (
                        <LayoutSidebar
                            orgId={orgId}
                            orgs={orgs}
                            navItems={navItems}
                            defaultSidebarCollapsed={initialSidebarCollapsed}
                        />
                    )}

                    {/* Main content area */}
                    <div
                        className={cn(
                            "flex-1 flex flex-col h-full min-w-0 relative",
                            !showSidebar && "w-full"
                        )}
                    >
                        {/* Mobile header */}
                        {showHeader && (
                            <LayoutMobileMenu
                                orgId={orgId}
                                orgs={orgs}
                                navItems={navItems}
                                launcherNavItems={launcherNavItems}
                                showSidebar={showSidebar}
                                showTopBar={showTopBar}
                                launcherMode={launcherMode}
                                showViewAsAdmin={showViewAsAdmin}
                            />
                        )}

                        {/* Desktop header */}
                        {showHeader && (
                            <LayoutHeader
                                showTopBar={showTopBar}
                                launcherMode={launcherMode}
                                orgId={orgId}
                                orgs={orgs}
                                showViewAsAdmin={showViewAsAdmin}
                                launcherNavItems={launcherNavItems}
                            />
                        )}

                        {/* Main content */}
                        <main className="flex-1 overflow-y-auto p-3 md:p-6 w-full">
                            <div
                                className={cn(
                                    "container mx-auto max-w-12xl mb-12",
                                    showHeader && "md:pt-14" // Add top padding only on desktop to account for fixed header
                                )}
                            >
                                <RemountOnAiChange>
                                    {children}
                                </RemountOnAiChange>
                            </div>
                        </main>
                    </div>
                </div>
            </EnvProvider>
        </CommandPaletteProvider>
    );
}
