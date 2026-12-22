import { crc32 } from "zlib";

// AWS event-stream binary framing (`application/vnd.amazon.eventstream`),
// used by Bedrock's converse-stream and invoke-with-response-stream.
//
// Message layout:
//   total length (u32) | headers length (u32) | prelude CRC32 (u32)
//   headers | payload | message CRC32 (u32)
// Header: name length (u8) | name | value type (u8) | value

export type EventStreamMessage = {
    headers: Record<string, string | number | boolean>;
    payload: Uint8Array;
};

const PRELUDE_LENGTH = 12;
const MIN_MESSAGE_LENGTH = 16;

function readHeaders(buf: Buffer): Record<string, string | number | boolean> {
    const headers: Record<string, string | number | boolean> = {};
    let offset = 0;
    while (offset < buf.length) {
        const nameLength = buf.readUInt8(offset);
        offset += 1;
        const name = buf.toString("utf8", offset, offset + nameLength);
        offset += nameLength;
        const type = buf.readUInt8(offset);
        offset += 1;
        switch (type) {
            case 0:
                headers[name] = true;
                break;
            case 1:
                headers[name] = false;
                break;
            case 2:
                headers[name] = buf.readInt8(offset);
                offset += 1;
                break;
            case 3:
                headers[name] = buf.readInt16BE(offset);
                offset += 2;
                break;
            case 4:
                headers[name] = buf.readInt32BE(offset);
                offset += 4;
                break;
            case 5:
                headers[name] = Number(buf.readBigInt64BE(offset));
                offset += 8;
                break;
            case 6: {
                const len = buf.readUInt16BE(offset);
                offset += 2 + len;
                break;
            }
            case 7: {
                const len = buf.readUInt16BE(offset);
                offset += 2;
                headers[name] = buf.toString("utf8", offset, offset + len);
                offset += len;
                break;
            }
            case 8:
                headers[name] = Number(buf.readBigInt64BE(offset));
                offset += 8;
                break;
            case 9:
                headers[name] = buf.toString("hex", offset, offset + 16);
                offset += 16;
                break;
            default:
                throw new Error(`Unknown event-stream header type ${type}`);
        }
    }
    return headers;
}

/** Splits an event-stream byte stream, fed in arbitrary chunks, into messages. */
export class EventStreamDecoder {
    private buffer: Buffer = Buffer.alloc(0);

    push(chunk: Uint8Array): EventStreamMessage[] {
        this.buffer =
            this.buffer.length === 0
                ? Buffer.from(chunk)
                : Buffer.concat([this.buffer, chunk]);
        const out: EventStreamMessage[] = [];
        while (this.buffer.length >= PRELUDE_LENGTH) {
            const totalLength = this.buffer.readUInt32BE(0);
            if (totalLength < MIN_MESSAGE_LENGTH) {
                throw new Error("Malformed event-stream message length");
            }
            if (this.buffer.length < totalLength) {
                break;
            }
            const headersLength = this.buffer.readUInt32BE(4);
            const preludeCrc = this.buffer.readUInt32BE(8);
            if (crc32(this.buffer.subarray(0, 8)) !== preludeCrc) {
                throw new Error("Event-stream prelude checksum mismatch");
            }
            const messageCrc = this.buffer.readUInt32BE(totalLength - 4);
            if (
                crc32(this.buffer.subarray(0, totalLength - 4)) !== messageCrc
            ) {
                throw new Error("Event-stream message checksum mismatch");
            }
            const headersStart = PRELUDE_LENGTH;
            const payloadStart = headersStart + headersLength;
            out.push({
                headers: readHeaders(
                    this.buffer.subarray(headersStart, payloadStart)
                ),
                payload: Uint8Array.prototype.slice.call(
                    this.buffer,
                    payloadStart,
                    totalLength - 4
                )
            });
            this.buffer = this.buffer.subarray(totalLength);
        }
        return out;
    }
}

/** Encodes one event-stream message. Header values are written as strings. */
export function encodeEventStreamMessage(
    headers: Record<string, string>,
    payload: Uint8Array | string
): Buffer {
    const headerParts: Buffer[] = [];
    for (const [name, value] of Object.entries(headers)) {
        const nameBuf = Buffer.from(name, "utf8");
        const valueBuf = Buffer.from(value, "utf8");
        const part = Buffer.alloc(1 + nameBuf.length + 1 + 2 + valueBuf.length);
        let o = 0;
        part.writeUInt8(nameBuf.length, o);
        o += 1;
        nameBuf.copy(part, o);
        o += nameBuf.length;
        part.writeUInt8(7, o);
        o += 1;
        part.writeUInt16BE(valueBuf.length, o);
        o += 2;
        valueBuf.copy(part, o);
        headerParts.push(part);
    }
    const headersBuf = Buffer.concat(headerParts);
    const payloadBuf =
        typeof payload === "string"
            ? Buffer.from(payload, "utf8")
            : Buffer.from(payload);
    const totalLength =
        PRELUDE_LENGTH + headersBuf.length + payloadBuf.length + 4;
    const message = Buffer.alloc(totalLength);
    message.writeUInt32BE(totalLength, 0);
    message.writeUInt32BE(headersBuf.length, 4);
    message.writeUInt32BE(crc32(message.subarray(0, 8)), 8);
    headersBuf.copy(message, PRELUDE_LENGTH);
    payloadBuf.copy(message, PRELUDE_LENGTH + headersBuf.length);
    message.writeUInt32BE(
        crc32(message.subarray(0, totalLength - 4)),
        totalLength - 4
    );
    return message;
}

/** An `:event-type` event message with a JSON payload, as Bedrock sends them. */
export function encodeEventStreamEvent(
    eventType: string,
    payload: unknown
): Buffer {
    return encodeEventStreamMessage(
        {
            ":event-type": eventType,
            ":content-type": "application/json",
            ":message-type": "event"
        },
        JSON.stringify(payload)
    );
}

/** Message and type of an `exception` / `error` message, or null for events. */
export function eventStreamError(
    message: EventStreamMessage
): { type: string; message: string } | null {
    const messageType = message.headers[":message-type"];
    if (messageType !== "exception" && messageType !== "error") {
        return null;
    }
    const type =
        String(
            message.headers[":exception-type"] ??
                message.headers[":error-code"] ??
                "error"
        ) || "error";
    let text = Buffer.from(message.payload).toString("utf8");
    try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed.message === "string") {
            text = parsed.message;
        } else if (parsed && typeof parsed.Message === "string") {
            text = parsed.Message;
        }
    } catch {
        // keep raw text
    }
    return {
        type,
        message: String(message.headers[":error-message"] ?? "") || text || type
    };
}
