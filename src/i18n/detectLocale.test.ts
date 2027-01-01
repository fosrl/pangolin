import { test } from "node:test";
import assert from "node:assert/strict";
import { detectLocale } from "./detectLocale";

test("detectLocale", () => {
    assert.equal(
        detectLocale("zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7,ja;q=0.6"),
        "zh-TW",
        "An exact regional match should take precedence over a language fallback"
    );
    assert.equal(
        detectLocale("ZH-tw"),
        "zh-TW",
        "Locale matching should be case-insensitive"
    );
    assert.equal(
        detectLocale("  zh-TW ; q=1 , zh-CN;q=0.8 "),
        "zh-TW",
        "Whitespace and quality parameters should not prevent an exact match"
    );
    assert.equal(
        detectLocale("zh-CN,zh-TW;q=0.9"),
        "zh-CN",
        "Simplified Chinese should still match exactly"
    );
    assert.equal(
        detectLocale("zh"),
        "zh-CN",
        "A generic Chinese preference should retain the existing fallback"
    );
    assert.equal(
        detectLocale("en-GB,en;q=0.9"),
        "en-US",
        "An unsupported region should fall back to a supported locale for the language"
    );
    assert.equal(
        detectLocale("sv-SE,zh-TW;q=0.9"),
        "zh-TW",
        "The next preference should be used when a language is unsupported"
    );
    assert.equal(
        detectLocale("zh-CN;q=0.5,zh-TW;q=0.9"),
        "zh-TW",
        "Preferences should be evaluated by quality"
    );
    assert.equal(
        detectLocale("zh-TW;q=0,fr-FR;q=0.8"),
        "fr-FR",
        "Locales with zero quality should be excluded"
    );
    assert.equal(
        detectLocale("*,de-DE;q=0.8"),
        "de-DE",
        "A wildcard should not obscure a supported preference"
    );
    assert.equal(
        detectLocale("sv-SE"),
        undefined,
        "An unsupported language should not match"
    );
    assert.equal(
        detectLocale("ja,en-US;q=0.8"),
        "ja-JP",
        "A generic Japanese preference should match Japanese"
    );
    assert.equal(
        detectLocale(""),
        undefined,
        "An empty Accept-Language header should not match"
    );
});
