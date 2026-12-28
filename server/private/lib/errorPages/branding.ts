/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import fs from "node:fs";
import path from "node:path";
import { build } from "@server/build";
import logger from "@server/logger";
import license from "#private/license/license";
import privateConfig from "#private/lib/config";
import {
    escapeHtml,
    type ErrorPageBranding
} from "@server/lib/errorPages";
import { pangolinLogo } from "@server/lib/errorPages/pangolinLogo";

type BrandingConfig = NonNullable<
    ReturnType<typeof privateConfig.getRawPrivateConfig>["branding"]
>;

const COLOR_VARIABLES: Record<string, string[]> = {
    background: ["--bg"],
    foreground: ["--fg"],
    "muted-foreground": ["--muted-fg"],
    border: ["--border"],
    primary: ["--primary", "--primary-hover"],
    "primary-foreground": ["--primary-fg"],
    accent: ["--hover"]
};

const SAFE_CSS_VALUE = /^[#a-zA-Z0-9(),.%\s/+-]{1,100}$/;

const LOGO_TYPES: Record<string, string> = {
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".ico": "image/x-icon"
};

const MAX_LOGO_BYTES = 256 * 1024;

type LogoSource = { src: string; origin?: string };

function resolveLogo(
    logoPath: string,
    publicDir: string
): LogoSource | null {
    if (/^https?:\/\//i.test(logoPath)) {
        try {
            return { src: logoPath, origin: new URL(logoPath).origin };
        } catch {
            logger.warn(`Error page branding: invalid logo URL ${logoPath}`);
            return null;
        }
    }

    const root = path.resolve(publicDir);
    const segments = path.posix
        .normalize(`/${logoPath}`)
        .split("/")
        .filter(Boolean);
    const file = path.join(root, ...segments);
    if (segments.length === 0 || !file.startsWith(root + path.sep)) {
        logger.warn(`Error page branding: logo path outside public: ${logoPath}`);
        return null;
    }

    const type = LOGO_TYPES[path.extname(file).toLowerCase()];
    if (!type) {
        logger.warn(`Error page branding: unsupported logo type: ${logoPath}`);
        return null;
    }

    try {
        const data = fs.readFileSync(file);
        if (data.length > MAX_LOGO_BYTES) {
            logger.warn(
                `Error page branding: logo larger than ${MAX_LOGO_BYTES} bytes, not shown: ${logoPath}`
            );
            return null;
        }
        return { src: `data:${type};base64,${data.toString("base64")}` };
    } catch (e) {
        logger.warn(`Error page branding: cannot read logo ${file}: ${e}`);
        return null;
    }
}

function buildLogo(
    branding: BrandingConfig,
    appName: string,
    publicDir: string,
    imgSources: Set<string>
): string {
    const showLogo = branding.error_pages?.show_logo ?? true;
    if (!showLogo) {
        // keeps the theme toggle on the right
        return "<span></span>";
    }

    const lightPath = branding.logo?.light_path;
    const darkPath = branding.logo?.dark_path;
    const light = lightPath ? resolveLogo(lightPath, publicDir) : null;
    const dark = darkPath ? resolveLogo(darkPath, publicDir) : null;

    const img = (source: LogoSource, className?: string) => {
        if (source.origin) imgSources.add(source.origin);
        const cls = className ? ` class="${className}"` : "";
        return `<img${cls} src="${escapeHtml(source.src)}" alt="${escapeHtml(appName)}">`;
    };

    if (light && dark && light.src !== dark.src) {
        return `<span class="logo">${img(light, "logo-light")}${img(dark, "logo-dark")}</span>`;
    }
    if (light || dark) {
        return `<span class="logo">${img((light ?? dark)!)}</span>`;
    }

    if (appName !== "Pangolin") {
        return `<span class="logo logo-text">${escapeHtml(appName)}</span>`;
    }
    return pangolinLogo;
}

function buildStyle(branding: BrandingConfig): string {
    const block = (
        selector: string,
        colors: Record<string, string | undefined> | undefined
    ) => {
        const declarations: string[] = [];
        for (const [key, value] of Object.entries(colors ?? {})) {
            const variables = COLOR_VARIABLES[key];
            if (!variables || !value) continue;
            if (!SAFE_CSS_VALUE.test(value)) {
                logger.warn(
                    `Error page branding: ignoring color ${key}: ${JSON.stringify(value)}`
                );
                continue;
            }
            for (const variable of variables) {
                declarations.push(`${variable}: ${value.trim()};`);
            }
        }
        return declarations.length
            ? `${selector} { ${declarations.join(" ")} }`
            : "";
    };

    const css = [
        block(":root", branding.colors?.light),
        block(':root[data-theme="dark"]', branding.colors?.dark)
    ]
        .filter(Boolean)
        .join("\n    ");

    return css ? `<style>\n    ${css}\n  </style>` : "";
}

function buildSupport(branding: BrandingConfig): string {
    const support = branding.error_pages?.support;
    if (!support) return "";

    const text = escapeHtml(support.text);
    const href = support.href?.trim();
    if (href && /^(https?:|mailto:|tel:)/i.test(href)) {
        return `<p class="support muted"><a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${text}</a></p>`;
    }
    return `<p class="support muted">${text}</p>`;
}

function buildPoweredBy(
    branding: BrandingConfig,
    appName: string
): string | null {
    const hide =
        branding.error_pages?.hide_powered_by ??
        branding.hide_powered_by ??
        false;
    if (hide) return null;

    if (appName === "Pangolin") {
        return 'Powered by <a href="https://pangolin.net" target="_blank" rel="noopener noreferrer">Pangolin</a>';
    }
    return `Powered by ${escapeHtml(appName)}`;
}

export function buildErrorPageBranding(
    branding: BrandingConfig,
    publicDir: string
): ErrorPageBranding {
    const appName = branding.app_name?.trim() || "Pangolin";
    const imgSources = new Set<string>();

    return {
        appName,
        logoHtml: buildLogo(branding, appName, publicDir, imgSources),
        poweredByHtml: buildPoweredBy(branding, appName),
        styleHtml: buildStyle(branding),
        supportHtml: buildSupport(branding),
        imgSources: [...imgSources]
    };
}

const LICENSE_RECHECK_MS = 60_000;

let built: ErrorPageBranding | null | undefined;
let unlocked: { value: boolean; checkedAt: number } | undefined;

export async function getErrorPageBranding(): Promise<ErrorPageBranding | null> {
    if (build !== "enterprise") return null;

    try {
        if (built === undefined) {
            const branding = privateConfig.getRawPrivateConfig().branding;
            built = branding
                ? buildErrorPageBranding(
                      branding,
                      path.join(process.cwd(), "public")
                  )
                : null;
        }
        if (!built) return null;

        const now = Date.now();
        if (!unlocked || now - unlocked.checkedAt > LICENSE_RECHECK_MS) {
            unlocked = { value: await license.isUnlocked(), checkedAt: now };
        }
        return unlocked.value ? built : null;
    } catch (e) {
        logger.error(`Error page branding failed, using the default: ${e}`);
        return null;
    }
}
