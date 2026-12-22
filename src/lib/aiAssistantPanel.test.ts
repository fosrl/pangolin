import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
    AI_PANEL_DEFAULT_WIDTH,
    AI_PANEL_MAX_WIDTH,
    AI_PANEL_MIN_WIDTH,
    clampPanelWidth,
    loadPanelMode,
    savePanelMode
} from "./aiAssistantPanel";

describe("assistant panel width", () => {
    test("stays within its limits", () => {
        assert.equal(clampPanelWidth(500, 1920), 500);
        assert.equal(clampPanelWidth(100, 1920), AI_PANEL_MIN_WIDTH);
        assert.equal(clampPanelWidth(5000, 1920), AI_PANEL_MAX_WIDTH);
        assert.equal(clampPanelWidth(500.6, 1920), 501);
    });

    test("leaves the dashboard room in a narrow window", () => {
        assert.equal(clampPanelWidth(700, 1100), 540);
        // never below the minimum, however narrow
        assert.equal(clampPanelWidth(700, 600), AI_PANEL_MIN_WIDTH);
    });

    test("a bad saved value falls back to the default", () => {
        assert.equal(clampPanelWidth(NaN, 1920), AI_PANEL_DEFAULT_WIDTH);
    });

    test("the panel reopens as it was, per user", () => {
        const data = new Map<string, string>();
        const previous = globalThis.localStorage;
        globalThis.localStorage = {
            getItem: (k: string) => data.get(k) ?? null,
            setItem: (k: string, v: string) => void data.set(k, v),
            removeItem: (k: string) => void data.delete(k)
        } as Storage;
        try {
            assert.equal(loadPanelMode("u1"), "closed");
            savePanelMode("u1", "open");
            assert.equal(loadPanelMode("u1"), "open");
            assert.equal(loadPanelMode("u2"), "closed");
            savePanelMode("u1", "minimized");
            assert.equal(loadPanelMode("u1"), "minimized");
            savePanelMode("u1", "closed");
            assert.equal(loadPanelMode("u1"), "closed");
            assert.equal(data.size, 0);
        } finally {
            globalThis.localStorage = previous;
        }
    });
});
