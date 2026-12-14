import express from "express";
import { initRequestAuthStateMiddleware } from "@server/middlewares/initRequestAuthState";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import config from "@server/lib/config";
import logger from "@server/logger";
import {
    errorHandlerMiddleware,
    notFoundMiddleware
} from "@server/middlewares";
import { internalRouter } from "#dynamic/routers/internal";
import { stripDuplicateSesions } from "./middlewares/stripDuplicateSessions";

const internalPort = config.getRawConfig().server.internal_port;

export function createInternalServer() {
    const internalServer = express();
    internalServer.use(initRequestAuthStateMiddleware);

    const trustProxy = config.getRawConfig().server.trust_proxy;
    if (trustProxy) {
        internalServer.set("trust proxy", trustProxy);
    }

    internalServer.use(helmet());
    internalServer.use(cors());
    internalServer.use(stripDuplicateSesions);
    internalServer.use(cookieParser());
    internalServer.use(express.json());

    const prefix = `/api/v1`;
    internalServer.use(prefix, internalRouter);

    internalServer.use(notFoundMiddleware);
    internalServer.use(errorHandlerMiddleware);

    const httpServer = internalServer.listen(internalPort, (err?: any) => {
        if (err) throw err;
        logger.info(
            `Internal API server is running on http://localhost:${internalPort}`
        );
    });

    // Badger (Go) keeps idle connections for up to 90s. Keep them open longer
    // than that so Node never closes a socket Badger is about to reuse.
    httpServer.keepAliveTimeout = 95_000;
    httpServer.headersTimeout = 96_000;

    return internalServer;
}
