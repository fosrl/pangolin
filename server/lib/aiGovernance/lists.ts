import { z } from "zod";
import { db, roleAiAppLists, aiAppLists, Transaction } from "@server/db";
import { and, eq, inArray } from "drizzle-orm";
import {
    AI_APP_IDS,
    aiAppSupportsRegulation,
    aiAppSupportsUpstream,
    isAiAppId
} from "@app/lib/aiAppCatalog";

const appIds = (match: (id: string) => boolean) =>
    AI_APP_IDS.filter(match).join(", ");

/** The app ids and what each allows, for field descriptions. */
export const AI_APP_IDS_NOTE = `App ids that can be blocked, guarded or routed through an AI gateway: ${appIds(aiAppSupportsUpstream)}. Blocked or guarded: ${appIds((id) => aiAppSupportsRegulation(id) && !aiAppSupportsUpstream(id))}. Only blocked: ${appIds((id) => !aiAppSupportsRegulation(id))}.`;

export const aiAppIdsSchema = z
    .array(z.string().refine(isAiAppId, { message: "Unknown AI app" }))
    .max(100)
    .transform((ids) => [...new Set(ids)]);

/** App ids stored on a list, ignoring any no longer in the catalog. */
export function parseListApps(value: string | null | undefined): string[] {
    if (!value) return [];
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed)
            ? parsed.filter(
                  (id): id is string => typeof id === "string" && isAiAppId(id)
              )
            : [];
    } catch {
        return [];
    }
}

/** Ids of the AI app lists each of these roles selects. */
export async function getListIdsForRoles(
    roleIds: number[],
    trx: Transaction | typeof db = db
): Promise<number[]> {
    if (roleIds.length === 0) return [];
    const rows = await trx
        .selectDistinct({ aiAppListId: roleAiAppLists.aiAppListId })
        .from(roleAiAppLists)
        .where(inArray(roleAiAppLists.roleId, roleIds));
    return rows.map((r) => r.aiAppListId);
}

/** Roles that select this list. */
export async function getRoleIdsUsingAiAppList(
    aiAppListId: number,
    trx: Transaction | typeof db = db
): Promise<number[]> {
    const rows = await trx
        .select({ roleId: roleAiAppLists.roleId })
        .from(roleAiAppLists)
        .where(eq(roleAiAppLists.aiAppListId, aiAppListId));
    return rows.map((r) => r.roleId);
}

export async function allAiAppListsBelongToOrg(
    orgId: string,
    listIds: number[],
    trx: Transaction | typeof db = db
): Promise<boolean> {
    if (listIds.length === 0) return true;
    const rows = await trx
        .select({ id: aiAppLists.aiAppListId })
        .from(aiAppLists)
        .where(
            and(
                eq(aiAppLists.orgId, orgId),
                inArray(aiAppLists.aiAppListId, listIds)
            )
        );
    return rows.length === new Set(listIds).size;
}

/** Replaces the lists a role selects. */
export async function setRoleAiAppListIds(
    trx: Transaction | typeof db,
    roleId: number,
    listIds: number[]
): Promise<void> {
    await trx.delete(roleAiAppLists).where(eq(roleAiAppLists.roleId, roleId));
    const unique = [...new Set(listIds)];
    if (unique.length > 0) {
        await trx
            .insert(roleAiAppLists)
            .values(unique.map((aiAppListId) => ({ roleId, aiAppListId })));
    }
}
