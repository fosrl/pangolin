import { Router } from "express";
import * as gerbil from "@server/routers/gerbil";
import * as traefik from "@server/routers/traefik";
import * as resource from "@server/routers/resource";
import * as badger from "@server/routers/badger";
import * as auth from "@server/routers/auth";
import * as supporterKey from "@server/routers/supporterKey";
import * as idp from "@server/routers/idp";
import * as ssh from "@server/routers/ssh";
import HttpCode from "@server/types/HttpCode";
import {
    verifyResourceAccess,
    verifySessionUserMiddleware,
    verifyUserFromResourceSessionMiddleware
} from "@server/middlewares";
import * as ws from "@server/routers/ws";
import * as browserTarget from "@server/routers/browserGatewayTarget";
import * as errorPages from "@server/routers/errorPages";

// Root routes
export const internalRouter = Router();

internalRouter.get("/", (_, res) => {
    res.status(HttpCode.OK).json({ message: "Healthy" });
});

internalRouter.get("/traefik-config", traefik.traefikConfigProvider);

internalRouter.get("/error-pages/:code", errorPages.serveErrorPage);

internalRouter.get(
    "/resource-session/:resourceId/:token",
    auth.checkResourceSession
);

internalRouter.post(
    `/resource/:resourceId/get-exchange-token`,
    verifySessionUserMiddleware,
    verifyResourceAccess,
    resource.getExchangeToken
);

internalRouter.get(
    `/supporter-key/visible`,
    supporterKey.isSupporterKeyVisible
);

internalRouter.get("/idp", idp.listIdps);

internalRouter.get("/idp/:idpId", idp.getIdpWithoutSecrets);

internalRouter.post(
    "/org/:orgId/ssh/sign-key",
    verifyUserFromResourceSessionMiddleware,
    ssh.signSshKey
);

// Gerbil routes
const gerbilRouter = Router();
internalRouter.use("/gerbil", gerbilRouter);

// Use local gerbil endpoints
gerbilRouter.post("/receive-bandwidth", gerbil.receiveBandwidth);
gerbilRouter.post("/update-hole-punch", gerbil.updateHolePunch);
gerbilRouter.post("/get-all-relays", gerbil.getAllRelays);
gerbilRouter.post("/get-resolved-hostname", gerbil.getResolvedHostname);

// WE HANDLE THE PROXY INSIDE OF THIS FUNCTION
// SO IT REGISTERS THE EXIT NODE LOCALLY AS WELL
gerbilRouter.post("/get-config", gerbil.getConfig);

// Badger routes
const badgerRouter = Router();
internalRouter.use("/badger", badgerRouter);

badgerRouter.post("/verify-session", badger.verifyResourceSession);

badgerRouter.post("/exchange-session", badger.exchangeSession);

internalRouter.get("/resource/browser-target", browserTarget.getBrowserTarget);

// Microsoft Entra ID sign-in for browser RDP; driven by the dashboard pages
// under /auth/idp/:idpId/rdp so no cross-origin call is needed.
internalRouter.post(
    "/idp/:idpId/rdp-entra/generate-url",
    idp.generateRdpEntraUrl
);
internalRouter.post(
    "/idp/:idpId/rdp-entra/validate-callback",
    idp.validateRdpEntraCallback
);

internalRouter.get(
    "/ws/round-trip-message/:messageId",
    verifyUserFromResourceSessionMiddleware,
    ws.checkRoundTripMessage
);
