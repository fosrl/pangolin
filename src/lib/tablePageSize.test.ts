import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    applyStoredPageSizeToSearchParams,
    formatTablePageSizeCookie,
    getTablePageSizeCookieName,
    parseStoredTablePageSize
} from "./tablePageSize";

describe("getTablePageSizeCookieName", () => {
    it("formats standard table IDs consistently", () => {
        assert.equal(
            getTablePageSizeCookieName("proxy-resources"),
            "datatable-proxy-resources-page-size"
        );
        assert.equal(
            getTablePageSizeCookieName("internal-resources"),
            "datatable-internal-resources-page-size"
        );
    });

    it("sanitizes unsafe cookie name characters", () => {
        assert.equal(
            getTablePageSizeCookieName("my table;id=1"),
            "datatable-my_table_id_1-page-size"
        );
    });
});

describe("parseStoredTablePageSize", () => {
    it("accepts positive integers within bounds", () => {
        assert.equal(parseStoredTablePageSize("1"), 1);
        assert.equal(parseStoredTablePageSize("20"), 20);
        assert.equal(parseStoredTablePageSize("50"), 50);
        assert.equal(parseStoredTablePageSize("100"), 100);
        assert.equal(parseStoredTablePageSize("  40  "), 40);
    });

    it("rejects out-of-range, non-integer, or malformed values", () => {
        assert.equal(parseStoredTablePageSize(undefined), undefined);
        assert.equal(parseStoredTablePageSize(null), undefined);
        assert.equal(parseStoredTablePageSize(""), undefined);
        assert.equal(parseStoredTablePageSize("0"), undefined);
        assert.equal(parseStoredTablePageSize("-10"), undefined);
        assert.equal(parseStoredTablePageSize("101"), undefined);
        assert.equal(parseStoredTablePageSize("20.5"), undefined);
        assert.equal(parseStoredTablePageSize("20abc"), undefined);
        assert.equal(parseStoredTablePageSize("NaN"), undefined);
    });
});

describe("applyStoredPageSizeToSearchParams", () => {
    it("applies a valid stored page size when URL has no pageSize param", () => {
        const params = new URLSearchParams({ status: "approved" });
        applyStoredPageSizeToSearchParams(params, "100");
        assert.equal(params.get("pageSize"), "100");
    });

    it("prefers explicit URL pageSize query param over stored cookie", () => {
        const params = new URLSearchParams({
            page: "1",
            pageSize: "25",
            status: "approved"
        });
        applyStoredPageSizeToSearchParams(params, "100");
        assert.equal(params.get("pageSize"), "25");
    });

    it("falls back to stored cookie when URL pageSize param is empty", () => {
        const params = new URLSearchParams({ pageSize: "  " });
        applyStoredPageSizeToSearchParams(params, "50");
        assert.equal(params.get("pageSize"), "50");
    });

    it("leaves searchParams unchanged when cookie is missing or invalid", () => {
        const params1 = new URLSearchParams({ status: "approved" });
        applyStoredPageSizeToSearchParams(params1, undefined);
        assert.equal(params1.get("pageSize"), null);

        const params2 = new URLSearchParams({ status: "approved" });
        applyStoredPageSizeToSearchParams(params2, "9999");
        assert.equal(params2.get("pageSize"), null);
    });
});

describe("formatTablePageSizeCookie", () => {
    it("builds a SameSite=Lax root-scoped cookie string", () => {
        assert.equal(
            formatTablePageSizeCookie("proxy-resources", 100),
            "datatable-proxy-resources-page-size=100; Path=/; Max-Age=31536000; SameSite=Lax"
        );
    });

    it("adds Secure attribute when requested", () => {
        assert.equal(
            formatTablePageSizeCookie("proxy-resources", 50, { secure: true }),
            "datatable-proxy-resources-page-size=50; Path=/; Max-Age=31536000; SameSite=Lax; Secure"
        );
    });

    it("returns null for invalid page sizes", () => {
        assert.equal(formatTablePageSizeCookie("proxy-resources", 0), null);
        assert.equal(formatTablePageSizeCookie("proxy-resources", 500), null);
    });
});
