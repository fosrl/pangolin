import { cookies } from "next/headers";
import {
    applyStoredPageSizeToSearchParams,
    getTablePageSizeCookieName
} from "./tablePageSize";

export async function applyStoredTablePageSize(
    tableId: string,
    searchParams: URLSearchParams
): Promise<void> {
    if (searchParams.get("pageSize")?.trim()) {
        return;
    }

    const cookieStore = await cookies();
    const raw = cookieStore.get(getTablePageSizeCookieName(tableId))?.value;
    applyStoredPageSizeToSearchParams(searchParams, raw);
}
