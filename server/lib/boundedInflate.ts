import zlib from "zlib";
import { promisify } from "util";

const inflate = promisify(zlib.inflate);

// Largest frame accepted from a device, as sent. The WebSocket gateways use the
// same limit.
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;

// Largest size anything a device compressed may expand to. gzip can shrink
// repeated bytes about 1000 to 1, so without this a small message takes up
// gigabytes.
export const MAX_INFLATED_BYTES = 16 * 1024 * 1024;

/**
 * The JSON text of a frame from a device: binary frames are gzipped, text
 * frames are not. Throws when the frame expands past MAX_INFLATED_BYTES.
 */
export function decodeDeviceFrame(data: Buffer, isBinary: boolean): string {
    const decoded = isBinary
        ? zlib.gunzipSync(data, { maxOutputLength: MAX_INFLATED_BYTES })
        : data;
    return decoded.toString("utf-8");
}

/**
 * Expands the base64 zlib payload that devices put inside log messages. Rejects
 * when it expands past MAX_INFLATED_BYTES.
 */
export async function inflateBase64(compressed: string): Promise<string> {
    const inflated = await inflate(Buffer.from(compressed, "base64"), {
        maxOutputLength: MAX_INFLATED_BYTES
    });
    return inflated.toString("utf-8");
}
