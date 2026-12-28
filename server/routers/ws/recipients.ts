import type { ClientType } from "./types";

const CLIENT_TYPES: ClientType[] = ["newt", "olm", "remoteExitNode"];

/**
 * The kind of client a message is meant for, from the first part of its type
 * (`newt/wg/connect` is for a newt). Undefined when the type doesn't say.
 *
 * Sockets are looked up by client ID alone. If two kinds of client ever share an
 * ID, this keeps one from receiving what was meant for the other.
 */
export function getRecipientType(messageType: string): ClientType | undefined {
    const prefix = messageType.split("/")[0];
    return CLIENT_TYPES.find((clientType) => clientType === prefix);
}

export function filterRecipients<T extends { clientType?: ClientType }>(
    sockets: T[],
    messageType: string
): T[] {
    const recipientType = getRecipientType(messageType);
    return recipientType
        ? sockets.filter(({ clientType }) => clientType === recipientType)
        : sockets;
}
