/*
 * This file is part of a proprietary work.
 *
 * Copyright (c) 2025-2026 Fossorial, Inc.
 * All rights reserved.
 *
 * This file is licensed under the Fossorial Commercial License.
 * You may not use this file except in compliance with the License.
 * Unauthorized use, copying, modification, or distribution is strictly prohibited.
 *
 * This file is not licensed under the AGPLv3.
 */

import {
    handleRemoteExitNodeRegisterMessage,
    handleRemoteExitNodePingMessage
} from "#private/routers/remoteExitNode";
import { MessageHandler } from "@server/routers/ws";
import { handleDnsQueryLogMessage } from "#private/routers/olm/handleDnsQueryLogMessage";
import { handleAiEventLogMessage } from "#private/routers/olm/handleAiEventLogMessage";
import { handleAiApprovalRequestMessage } from "#private/routers/olm/handleAiApprovalRequestMessage";
import {
    handleConnectionLogMessage,
    handleSshSessionLogMessage
} from "#private/routers/newt";

export const messageHandlers: Record<string, MessageHandler> = {
    "remoteExitNode/register": handleRemoteExitNodeRegisterMessage,
    "remoteExitNode/ping": handleRemoteExitNodePingMessage,
    "newt/access-log": handleConnectionLogMessage,
    "newt/ssh-session-log": handleSshSessionLogMessage,
    "olm/dns/querylog": handleDnsQueryLogMessage,
    "olm/ai/eventlog": handleAiEventLogMessage,
    "olm/ai/approval/request": handleAiApprovalRequestMessage
};
