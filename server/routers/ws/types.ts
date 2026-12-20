import {
    Newt,
    newts,
    NewtSession,
    olms,
    Olm,
    OlmSession,
    RemoteExitNode,
    RemoteExitNodeSession,
    remoteExitNodes
} from "@server/db";
import { IncomingMessage } from "http";
import { WebSocket } from "ws";

// Custom interfaces
export interface WebSocketRequest extends IncomingMessage {
    token?: string;
}

export type ClientType = "newt" | "olm" | "remoteExitNode";

export interface AuthenticatedWebSocket extends WebSocket {
    client?: Newt | Olm | RemoteExitNode;
    clientType?: ClientType;
    connectionId?: string;
    isFullyConnected?: boolean;
    pendingMessages?: { data: Buffer; isBinary: boolean }[];
    configVersion?: number;
    isAlive?: boolean;
}

export interface TokenPayload {
    client: Newt | Olm | RemoteExitNode;
    session: NewtSession | OlmSession | RemoteExitNodeSession;
    clientType: ClientType;
}

export interface WSMessage {
    type: string;
    data: any;
    configVersion?: number;
}

export interface HandlerResponse {
    message: WSMessage;
    broadcast?: boolean;
    excludeSender?: boolean;
    targetClientId?: string;
    options?: SendMessageOptions;
}

export interface HandlerContext {
    message: WSMessage;
    client: Newt | Olm | RemoteExitNode | undefined;
    clientType: ClientType;
    sendToClient: (
        clientId: string,
        message: WSMessage,
        options?: SendMessageOptions
    ) => Promise<boolean>;
    broadcastToAllExcept: (
        message: WSMessage,
        excludeClientId?: string,
        options?: SendMessageOptions
    ) => Promise<void>;
}

export type MessageHandler = (
    context: HandlerContext
) => Promise<HandlerResponse | void>;

// Options for sending messages with config version tracking
export interface SendMessageOptions {
    incrementConfigVersion?: boolean;
    compress?: boolean;
}

export interface BatchSendMessage {
    clientId: string;
    message: WSMessage;
    options?: SendMessageOptions;
}

// Redis message types for cross-node communication. The id lets one Pangolin
// per region claim a message when forwarding it to the WebSocket gateways.
export type RedisMessage =
    | {
          type: "direct";
          targetClientId: string;
          message: WSMessage;
          fromNodeId: string;
      }
    | {
          type: "direct-batch";
          id?: string;
          messages: {
              targetClientId: string;
              message: WSMessage;
          }[];
          fromNodeId: string;
      }
    | {
          type: "broadcast";
          id?: string;
          excludeClientId?: string;
          message: WSMessage;
          fromNodeId: string;
          options?: SendMessageOptions;
      }
    | {
          type: "disconnect";
          id?: string;
          targetClientId: string;
          fromNodeId: string;
      }
    | {
          // An olm connected through a gateway: nodes holding its row in
          // their gateway cache read it again, since it may have changed
          // just before the connect (get-token switches clientId between
          // orgs).
          type: "gateway-olm-connected";
          olmId: string;
          fromNodeId: string;
      };
