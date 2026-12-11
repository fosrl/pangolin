import { Request, Response, NextFunction } from "express";
import logger from "@server/logger";
import createHttpError from "http-errors";
import HttpCode from "@server/types/HttpCode";

type TimeoutOverride = {
    matches: (req: Request) => boolean;
    timeoutMs: number;
};

/** `overrides`: requests that get another timeout, the first match wins. */
export function requestTimeoutMiddleware(
    timeoutMs: number = 30000,
    overrides: TimeoutOverride[] = []
) {
    return (req: Request, res: Response, next: NextFunction) => {
        const requestTimeoutMs =
            overrides.find((o) => o.matches(req))?.timeoutMs ?? timeoutMs;
        // Set a timeout for the request
        const timeout = setTimeout(() => {
            if (!res.headersSent) {
                logger.error(
                    `Request timeout: ${req.method} ${req.url} from ${req.ip}`
                );
                return next(
                    createHttpError(
                        HttpCode.REQUEST_TIMEOUT,
                        "Request timeout - operation took too long to complete"
                    )
                );
            }
        }, requestTimeoutMs);

        // Clear timeout when response finishes
        res.on("finish", () => {
            clearTimeout(timeout);
        });

        // Clear timeout when response closes
        res.on("close", () => {
            clearTimeout(timeout);
        });

        next();
    };
}

export default requestTimeoutMiddleware;
