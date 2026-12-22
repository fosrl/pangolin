/**
 * The assistant panel's width, which the user can drag. It's kept per
 * browser and stays within limits that leave the dashboard usable.
 */

export const AI_PANEL_DEFAULT_WIDTH = 440;
export const AI_PANEL_MIN_WIDTH = 360;
export const AI_PANEL_MAX_WIDTH = 720;
// the dashboard keeps at least this much room beside the panel
const MIN_PAGE_WIDTH = 560;

const STORAGE_KEY = "pangolin-ai-panel-width";

/** a width the panel can take in a window this wide */
export function clampPanelWidth(width: number, viewportWidth: number): number {
    const max = Math.max(
        AI_PANEL_MIN_WIDTH,
        Math.min(AI_PANEL_MAX_WIDTH, viewportWidth - MIN_PAGE_WIDTH)
    );
    if (!Number.isFinite(width)) return Math.min(AI_PANEL_DEFAULT_WIDTH, max);
    return Math.round(Math.min(max, Math.max(AI_PANEL_MIN_WIDTH, width)));
}

export function loadPanelWidth(): number {
    try {
        const saved = Number(localStorage.getItem(STORAGE_KEY));
        return saved > 0 ? saved : AI_PANEL_DEFAULT_WIDTH;
    } catch {
        return AI_PANEL_DEFAULT_WIDTH;
    }
}

export function savePanelWidth(width: number): void {
    try {
        if (width === AI_PANEL_DEFAULT_WIDTH)
            localStorage.removeItem(STORAGE_KEY);
        else localStorage.setItem(STORAGE_KEY, String(width));
    } catch {
        // storage blocked: the width lasts until the page reloads
    }
}

export type PanelMode = "closed" | "open" | "minimized";
const modeKey = (userId: string) => `pangolin-ai-panel-mode:${userId}`;

/** whether the panel was open, minimized or closed on the last page */
export function loadPanelMode(userId: string): PanelMode {
    try {
        const saved = localStorage.getItem(modeKey(userId));
        return saved === "open" || saved === "minimized" ? saved : "closed";
    } catch {
        return "closed";
    }
}

export function savePanelMode(userId: string, mode: PanelMode): void {
    try {
        if (mode === "closed") localStorage.removeItem(modeKey(userId));
        else localStorage.setItem(modeKey(userId), mode);
    } catch {
        // storage blocked: the panel starts closed next time
    }
}

/**
 * Sent on window once the assistant changed something and the page's server
 * data has been refreshed. The page content remounts on it, so forms and
 * providers that copied their data on mount show the new values.
 */
export const AI_CHANGED_EVENT = "pangolin:ai-assistant-changed";
