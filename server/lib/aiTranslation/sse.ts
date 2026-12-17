// Incremental Server-Sent Events parsing and writing for stream translation.

export type SseMessage = { event?: string; data: string };

/**
 * Parses an SSE byte stream fed in arbitrary chunks. Handles frames split
 * across chunks, CRLF line endings and multi-line `data:` fields. Comment
 * lines (`: ping`) are skipped.
 */
export class SseParser {
    private decoder = new TextDecoder();
    private buffer = "";
    private event: string | undefined;
    private dataLines: string[] = [];

    push(chunk: Uint8Array | string): SseMessage[] {
        this.buffer +=
            typeof chunk === "string"
                ? chunk
                : this.decoder.decode(chunk, { stream: true });
        return this.drain(false);
    }

    end(): SseMessage[] {
        this.buffer += this.decoder.decode();
        return this.drain(true);
    }

    private drain(final: boolean): SseMessage[] {
        const out: SseMessage[] = [];
        let newline: number;
        while ((newline = this.buffer.search(/\r\n|\r|\n/)) !== -1) {
            const line = this.buffer.slice(0, newline);
            const sepLength =
                this.buffer[newline] === "\r" &&
                this.buffer[newline + 1] === "\n"
                    ? 2
                    : 1;
            // A lone trailing "\r" may be the first half of "\r\n".
            if (
                !final &&
                this.buffer[newline] === "\r" &&
                newline + 1 === this.buffer.length
            ) {
                break;
            }
            this.buffer = this.buffer.slice(newline + sepLength);
            this.handleLine(line, out);
        }
        if (final) {
            if (this.buffer) {
                this.handleLine(this.buffer, out);
                this.buffer = "";
            }
            this.dispatch(out);
        }
        return out;
    }

    private handleLine(line: string, out: SseMessage[]) {
        if (line === "") {
            this.dispatch(out);
            return;
        }
        if (line.startsWith(":")) {
            return;
        }
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? "" : line.slice(colon + 1);
        if (value.startsWith(" ")) {
            value = value.slice(1);
        }
        if (field === "data") {
            this.dataLines.push(value);
        } else if (field === "event") {
            this.event = value;
        }
    }

    private dispatch(out: SseMessage[]) {
        if (this.dataLines.length > 0) {
            out.push({ event: this.event, data: this.dataLines.join("\n") });
        }
        this.event = undefined;
        this.dataLines = [];
    }
}

export function sseFrame(data: unknown, event?: string): string {
    const payload = typeof data === "string" ? data : JSON.stringify(data);
    return `${event ? `event: ${event}\n` : ""}data: ${payload}\n\n`;
}

/**
 * Incrementally splits a stream of concatenated JSON values, optionally
 * wrapped in a top-level array (Gemini's non-SSE `streamGenerateContent`
 * format: `[{...},\n{...}]`), into parsed values as each one completes.
 */
export class JsonArrayStreamParser {
    private decoder = new TextDecoder();
    private buffer = "";
    private depth = 0;
    private inString = false;
    private escaped = false;
    private start = -1;
    private scanned = 0;

    push(chunk: Uint8Array | string): unknown[] {
        this.buffer +=
            typeof chunk === "string"
                ? chunk
                : this.decoder.decode(chunk, { stream: true });
        return this.scan();
    }

    end(): unknown[] {
        this.buffer += this.decoder.decode();
        return this.scan();
    }

    private scan(): unknown[] {
        const out: unknown[] = [];
        for (let i = this.scanned; i < this.buffer.length; i++) {
            const ch = this.buffer[i];
            if (this.inString) {
                if (this.escaped) {
                    this.escaped = false;
                } else if (ch === "\\") {
                    this.escaped = true;
                } else if (ch === '"') {
                    this.inString = false;
                }
                continue;
            }
            if (ch === '"') {
                this.inString = true;
            } else if (ch === "{") {
                if (this.depth === 0) {
                    this.start = i;
                }
                this.depth++;
            } else if (ch === "}") {
                this.depth--;
                if (this.depth === 0 && this.start !== -1) {
                    const text = this.buffer.slice(this.start, i + 1);
                    try {
                        out.push(JSON.parse(text));
                    } catch {
                        // Not valid JSON on its own; skip it.
                    }
                    this.start = -1;
                }
            }
        }
        if (this.depth === 0) {
            this.buffer = "";
            this.scanned = 0;
        } else {
            this.buffer = this.buffer.slice(this.start);
            this.start = 0;
            this.scanned = this.buffer.length;
        }
        return out;
    }
}
