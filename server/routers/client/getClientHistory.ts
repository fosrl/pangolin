import {
    clients,
    currentFingerprint,
    db,
    fingerprintSnapshots
} from "@server/db";
import { tierMatrix } from "@server/lib/billing/tierMatrix";
import {
    PLATFORM_POSTURE_KEYS,
    POSTURE_KEYS,
    POSTURE_PLATFORMS,
    type PostureKey
} from "@server/lib/devicePostureChecks";
import { createApiSuccessResponses } from "@server/lib/openapi/createApiResponseSchema";
import { PaginationSchema } from "@server/lib/openapi/pagination";
import response from "@server/lib/response";
import logger from "@server/logger";
import { OpenAPITags, registry } from "@server/openApi";
import HttpCode from "@server/types/HttpCode";
import { desc, eq } from "drizzle-orm";
import { NextFunction, Request, Response } from "express";
import createHttpError from "http-errors";
import { z } from "zod";
import { fromError } from "zod-validation-error";
import { isLicensedOrSubscribed } from "#dynamic/lib/isLicencedOrSubscribed";

/** Enough for years of normal use; bounds a device that keeps changing. */
const MAX_SNAPSHOTS = 1000;

const DETAIL_FIELDS = [
    "osVersion",
    "kernelVersion",
    "deviceModel",
    "arch",
    "serialNumber",
    "hostname",
    "username"
] as const;

const paramsSchema = z.strictObject({
    clientId: z.coerce.number<string>().int().positive()
});

const querySchema = z.strictObject({
    pageSize: z.coerce
        .number<string>()
        .int()
        .positive()
        .max(100)
        .optional()
        .catch(10)
        .default(10)
        .openapi({
            type: "integer",
            default: 10,
            description: "Number of items per page"
        }),
    page: z.coerce
        .number<string>()
        .int()
        .positive()
        .optional()
        .catch(1)
        .default(1)
        .openapi({
            type: "integer",
            default: 1,
            description: "Page number to retrieve"
        })
});

const value = z.union([z.string(), z.boolean()]).nullable();

const responseSchema = z.object({
    history: z.array(
        z.object({
            snapshotId: z.number().int(),
            collectedAt: z.number().int().openapi({
                description:
                    "Epoch seconds when the device reported it. The change itself can be older: posture is collected when the device connects and about every minute while it is connected, and other details less often."
            }),
            earliest: z.boolean().openapi({
                description:
                    "Whether this is the oldest report kept, so there is nothing to compare it with and changes is empty."
            }),
            changes: z.array(
                z.object({
                    field: z.enum([...DETAIL_FIELDS, ...POSTURE_KEYS]),
                    from: value,
                    to: value
                })
            )
        })
    ),
    pagination: PaginationSchema
});

export type GetClientHistoryResponse = z.infer<typeof responseSchema>;
type HistoryEntry = GetClientHistoryResponse["history"][number];
type Snapshot = typeof fingerprintSnapshots.$inferSelect;

function postureKeysFor(platform: string | null): readonly PostureKey[] {
    const known = POSTURE_PLATFORMS.find((p) => p === platform?.toLowerCase());
    return known ? PLATFORM_POSTURE_KEYS[known] : [];
}

/** What changed between consecutive snapshots, given newest first. */
function snapshotHistory(
    snapshots: Snapshot[],
    includePosture: boolean
): HistoryEntry[] {
    const history: HistoryEntry[] = [];
    snapshots.forEach((snapshot, i) => {
        const { snapshotId, collectedAt } = snapshot;
        const previous = snapshots[i + 1];
        if (!previous) {
            // at the limit there are older ones, so this isn't the earliest
            if (snapshots.length < MAX_SNAPSHOTS) {
                history.push({
                    snapshotId,
                    collectedAt,
                    earliest: true,
                    changes: []
                });
            }
            return;
        }
        const changes = [
            ...DETAIL_FIELDS,
            ...(includePosture ? postureKeysFor(snapshot.platform) : [])
        ]
            .map((field) => ({
                field,
                from: previous[field] ?? null,
                to: snapshot[field] ?? null
            }))
            .filter(({ from, to }) => from !== to);
        if (changes.length > 0) {
            history.push({ snapshotId, collectedAt, earliest: false, changes });
        }
    });
    return history;
}

registry.registerPath({
    method: "get",
    path: "/client/{clientId}/history",
    description:
        "List how a client's device details (OS version, hostname and so on) and security posture changed over time, newest first. Kept for a year. Posture changes are only included when the organization's plan or license includes device posture.",
    tags: [OpenAPITags.Client],
    request: {
        params: z.object({ clientId: z.number() }),
        query: querySchema
    },
    responses: createApiSuccessResponses(responseSchema)
});

export async function getClientHistory(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<any> {
    try {
        const parsedParams = paramsSchema.safeParse(req.params);
        if (!parsedParams.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedParams.error).toString()
                )
            );
        }
        const parsedQuery = querySchema.safeParse(req.query);
        if (!parsedQuery.success) {
            return next(
                createHttpError(
                    HttpCode.BAD_REQUEST,
                    fromError(parsedQuery.error).toString()
                )
            );
        }
        const { clientId } = parsedParams.data;
        const { page, pageSize } = parsedQuery.data;

        const [client] = await db
            .select({ orgId: clients.orgId, olmId: clients.olmId })
            .from(clients)
            .where(eq(clients.clientId, clientId))
            .limit(1);
        if (!client) {
            return next(
                createHttpError(HttpCode.NOT_FOUND, "Client not found")
            );
        }

        const snapshots = client.olmId
            ? await db
                  .select({ snapshot: fingerprintSnapshots })
                  .from(fingerprintSnapshots)
                  .innerJoin(
                      currentFingerprint,
                      eq(
                          currentFingerprint.fingerprintId,
                          fingerprintSnapshots.fingerprintId
                      )
                  )
                  .where(eq(currentFingerprint.olmId, client.olmId))
                  .orderBy(desc(fingerprintSnapshots.snapshotId))
                  .limit(MAX_SNAPSHOTS)
            : [];

        const history = snapshotHistory(
            snapshots.map((row) => row.snapshot),
            await isLicensedOrSubscribed(client.orgId, tierMatrix.devicePosture)
        );

        return response<GetClientHistoryResponse>(res, {
            data: {
                history: history.slice((page - 1) * pageSize, page * pageSize),
                pagination: { total: history.length, page, pageSize }
            },
            success: true,
            error: false,
            message: "Client history retrieved successfully",
            status: HttpCode.OK
        });
    } catch (error) {
        logger.error(error);
        return next(
            createHttpError(HttpCode.INTERNAL_SERVER_ERROR, "An error occurred")
        );
    }
}
