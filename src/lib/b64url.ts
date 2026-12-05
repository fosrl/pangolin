export function b64url(input: string | Buffer) {
    return Buffer.from(input).toString("base64url");
}
