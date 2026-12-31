import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { renderErrorPage } from "./index";

// Runs the page's theme toggle script against the few browser APIs it uses.
function openThemeToggle(osTheme: "light" | "dark", saved?: string) {
    const html = renderErrorPage(404);
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
        .map(([, code]) => code)
        .find((code) => code.includes("theme-toggle"));
    assert.ok(script, "the page has a theme toggle script");
    // the first block is the toggle, the ones after it need a live page
    const toggleScript = script.slice(0, script.indexOf("})();") + 5);

    const storage = new Map(saved ? [["theme", saved]] : []);
    let click = () => {};
    const button = {
        dataset: {} as Record<string, string>,
        title: "",
        setAttribute() {},
        addEventListener: (_: string, listener: () => void) => {
            click = listener;
        }
    };
    const label = { textContent: "" };
    const root = { dataset: {} as Record<string, string> };

    vm.runInNewContext(toggleScript, {
        document: {
            documentElement: root,
            getElementById: (id: string) => {
                assert.ok(html.includes(`id="${id}"`), `no #${id} in the page`);
                return id === "theme-toggle" ? button : label;
            }
        },
        localStorage: {
            getItem: (key: string) => storage.get(key) ?? null,
            setItem: (key: string, value: string) => storage.set(key, value),
            removeItem: (key: string) => storage.delete(key)
        },
        window: {
            matchMedia: () => ({
                matches: osTheme === "dark",
                addEventListener() {}
            })
        }
    });

    return {
        click: () => click(),
        state: () => ({ label: label.textContent, page: root.dataset.theme })
    };
}

test("the theme toggle shows the current mode on every click", () => {
    const toggle = openThemeToggle("light");
    const seen = [toggle.state()];
    for (let i = 0; i < 3; i++) {
        toggle.click();
        seen.push(toggle.state());
    }

    assert.deepEqual(seen, [
        { label: "System", page: "light" },
        { label: "Light", page: "light" },
        { label: "Dark", page: "dark" },
        { label: "System", page: "light" }
    ]);
});

test("the theme toggle starts with the saved mode", () => {
    assert.deepEqual(openThemeToggle("light", "dark").state(), {
        label: "Dark",
        page: "dark"
    });
    assert.deepEqual(openThemeToggle("dark").state(), {
        label: "System",
        page: "dark"
    });
});
