import { db, resources, siteResources } from "@server/db";
import {
    listResourceAiBudgets,
    type ResourceAiBudgets,
    type ResourceAiBudgetTarget
} from "@server/lib/resourceAiBudgets";
import { response } from "@server/lib/response";
import logger from "@server/logger";
import HttpCode from "@server/types/HttpCode";
import { and, eq } from "drizzle-orm";
import { NextFunction, Request, Response } from "express";
import createHttpError from "http-errors";
import { fromZodError } from "zod-validation-error";
import { z } from "zod";

const publicParamsSchema = z.strictObject({
    orgId: z.string().min(1),
    resourceId: z.coerce.number().int().positive()
});

const siteParamsSchema = z.strictObject({
    orgId: z.string().min(1),
    siteResourceId: z.coerce.number().int().positive()
});

export type ListLauncherAiBudgetsResponse = ResourceAiBudgets;

async function isInferenceResource(
    orgId: string,
    target: ResourceAiBudgetTarget
): Promise<boolean> {
    if (target.resourceId !== undefined) {
        const [row] = await db
            .select({ mode: resources.mode })
            .from(resources)
            .where(
                and(
                    eq(resources.resourceId, target.resourceId),
                    eq(resources.orgId, orgId)
                )
            )
            .limit(1);
        return row?.mode === "inference";
    }
    const [row] = await db
        .select({ mode: siteResources.mode })
        .from(siteResources)
        .where(
            and(
                eq(siteResources.siteResourceId, target.siteResourceId),
                eq(siteResources.orgId, orgId)
            )
        )
        .limit(1);
    return row?.mode === "inference";
}

async function respondWithBudgets(
    req: Request,
    res: Response,
    next: NextFunction,
    target: ResourceAiBudgetTarget
) {
    const orgId = req.userOrgId;
    if (!orgId) {
        return next(
            createHttpError(HttpCode.BAD_REQUEST, "Invalid organization ID")
        );
    }

    const userId = req.user?.userId;
    if (!userId) {
        return next(
            createHttpError(HttpCode.UNAUTHORIZED, "User not authenticated")
        );
    }

    if (!(await isInferenceResource(orgId, target))) {
        return next(
            createHttpError(
                HttpCode.BAD_REQUEST,
                "AI budgets are only available for inference resources"
            )
        );
    }

    const data = await listResourceAiBudgets(orgId, userId, target);
    return response<ListLauncherAiBudgetsResponse>(res, {
        data,
        success: true,
        error: false,
        message: "Launcher AI budgets retrieved successfully",
        status: HttpCode.OK
    });
}

export async function listLauncherPublicAiBudgets(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsed = publicParamsSchema.safeParse(req.params);
        if (!parsed.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromZodError(parsed.error)
                )
            );
        }
        return await respondWithBudgets(req, res, next, {
            resourceId: parsed.data.resourceId
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Internal server error"
            )
        );
    }
}

export async function listLauncherSiteAiBudgets(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsed = siteParamsSchema.safeParse(req.params);
        if (!parsed.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromZodError(parsed.error)
                )
            );
        }
        return await respondWithBudgets(req, res, next, {
            siteResourceId: parsed.data.siteResourceId
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(
                HttpCode.INTERNAL_SERVER_ERROR,
                "Internal server error"
            )
        );
    }
}
