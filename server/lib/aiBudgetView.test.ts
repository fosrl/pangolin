import { test } from "node:test";
import assert from "node:assert/strict";
import {
    summarizeHeadroom,
    type AiBudgetUsageBase
} from "@server/lib/aiBudgetView";

function budget(
    budgetId: number,
    unit: AiBudgetUsageBase["unit"],
    remaining: number,
    enforcement: AiBudgetUsageBase["enforcement"] = "hard"
): AiBudgetUsageBase {
    return {
        budgetId,
        amount: 100,
        unit,
        period: "monthly",
        enforcement,
        used: 100 - remaining,
        remaining
    };
}

test("headroom is the smallest amount left across hard budgets", () => {
    assert.deepEqual(
        summarizeHeadroom([
            budget(1, "usd", 40),
            budget(2, "usd", 15),
            budget(3, "usd", 60)
        ]),
        [{ unit: "usd", remaining: 15, limitingBudgetId: 2 }]
    );
});

test("soft budgets never set the headroom", () => {
    assert.deepEqual(
        summarizeHeadroom([budget(1, "usd", 40), budget(2, "usd", 0, "soft")]),
        [{ unit: "usd", remaining: 40, limitingBudgetId: 1 }]
    );
    assert.deepEqual(summarizeHeadroom([budget(1, "usd", 0, "soft")]), []);
});

test("dollars and tokens get separate lines, dollars first", () => {
    assert.deepEqual(
        summarizeHeadroom([budget(1, "tokens", 500), budget(2, "usd", 9)]),
        [
            { unit: "usd", remaining: 9, limitingBudgetId: 2 },
            { unit: "tokens", remaining: 500, limitingBudgetId: 1 }
        ]
    );
});

test("a used-up budget gives zero headroom", () => {
    assert.deepEqual(
        summarizeHeadroom([budget(1, "usd", 0), budget(2, "usd", 30)]),
        [{ unit: "usd", remaining: 0, limitingBudgetId: 1 }]
    );
});
