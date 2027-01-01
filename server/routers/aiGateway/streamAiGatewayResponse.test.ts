import { test } from "node:test";
import assert from "node:assert/strict";
import { streamAiGatewayResponse } from "./streamAiGatewayResponse";

const content = 'data: {"choices":[{"delta":{"content":"hi"}}]}';
const usage = 'data: {"choices":[],"usage":{"total_tokens":3}}';
const done = "data: [DONE]";

// Feeds the chunks one at a time and records what had reached the client
// before each upstream read.
async function forward(chunks: string[]) {
    let written = "";
    const writtenBeforeRead: string[] = [];
    const encoder = new TextEncoder();
    let next = 0;
    const body = new ReadableStream<Uint8Array>(
        {
            pull(controller) {
                writtenBeforeRead.push(written);
                if (next === chunks.length) {
                    controller.close();
                    return;
                }
                controller.enqueue(encoder.encode(chunks[next++]));
            }
        },
        { highWaterMark: 0 }
    );
    const res: any = {
        writableEnded: false,
        status() {},
        setHeader() {},
        flushHeaders() {},
        off() {},
        write(data: string) {
            written += data;
        },
        end() {}
    };

    await streamAiGatewayResponse({
        res,
        upstreamRes: new Response(body, {
            headers: { "content-type": "text/event-stream" }
        }),
        isStream: true,
        injectedUsageOurselves: true,
        abortController: new AbortController(),
        onClientClose: () => {}
    });

    return { written, writtenBeforeRead };
}

for (const [name, eol] of [
    ["LF", "\n"],
    ["CRLF", "\r\n"]
]) {
    const sep = eol + eol;

    test(`forwards ${name} frames as they arrive`, async () => {
        const { written, writtenBeforeRead } = await forward([
            content + sep,
            usage + sep,
            done + sep
        ]);

        assert.equal(writtenBeforeRead[1], content + sep);
        assert.equal(written, content + sep + done + sep);
    });

    test(`holds back an incomplete ${name} frame`, async () => {
        const stream = content + sep + usage + sep + done + sep;
        // Split inside the separator that ends the usage frame.
        const cut = stream.indexOf(done) - 1;
        const { written, writtenBeforeRead } = await forward([
            stream.slice(0, cut),
            stream.slice(cut)
        ]);

        assert.equal(writtenBeforeRead[1], content + sep);
        assert.equal(written, content + sep + done + sep);
    });
}
