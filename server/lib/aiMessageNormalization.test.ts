import {
    normalizeAiRequest,
    normalizeAiResponse
} from "./aiMessageNormalization";
import { test } from "node:test";
import assert from "node:assert/strict";

// Tool calls carry no text content, so before they were rendered the session
// log showed an empty assistant message for OpenAI chat / Responses turns.

const CALL = '[tool_call: get_weather({"city":"Paris"})]';

test("OpenAI chat non-stream tool call is rendered", () => {
    const body = JSON.stringify({
        choices: [
            {
                message: {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                        {
                            id: "call_1",
                            type: "function",
                            function: {
                                name: "get_weather",
                                arguments: '{"city":"Paris"}'
                            }
                        }
                    ]
                }
            }
        ]
    });
    assert.deepEqual(
        normalizeAiResponse("openai_chat", body, false),
        [{ role: "assistant", content: CALL }],
        "non-stream tool call is rendered"
    );
});

test("OpenAI chat streamed tool call fragments are accumulated", () => {
    const frame = (delta: unknown) =>
        `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
    const text =
        frame({ role: "assistant", content: null }) +
        frame({
            tool_calls: [
                {
                    index: 0,
                    id: "call_1",
                    function: { name: "get_weather", arguments: "" }
                }
            ]
        }) +
        frame({
            tool_calls: [{ index: 0, function: { arguments: '{"city":' } }]
        }) +
        frame({
            tool_calls: [{ index: 0, function: { arguments: '"Paris"}' } }]
        }) +
        "data: [DONE]\n\n";
    assert.deepEqual(
        normalizeAiResponse("openai_chat", text, true),
        [{ role: "assistant", content: CALL }],
        "streamed tool call fragments are accumulated"
    );
});

test("OpenAI chat request assistant tool_calls are rendered", () => {
    const body = {
        messages: [
            { role: "user", content: "weather?" },
            {
                role: "assistant",
                content: null,
                tool_calls: [
                    {
                        id: "call_1",
                        type: "function",
                        function: {
                            name: "get_weather",
                            arguments: '{"city":"Paris"}'
                        }
                    }
                ]
            },
            { role: "tool", content: "sunny" }
        ]
    };
    assert.deepEqual(
        normalizeAiRequest("openai_chat", body),
        [
            { role: "user", content: "weather?" },
            { role: "assistant", content: CALL },
            { role: "tool", content: "sunny" }
        ],
        "assistant tool_calls in the request history are rendered"
    );
});

test("OpenAI Responses non-stream function_call is rendered", () => {
    const body = JSON.stringify({
        output: [
            {
                type: "function_call",
                name: "get_weather",
                arguments: '{"city":"Paris"}'
            }
        ]
    });
    assert.deepEqual(
        normalizeAiResponse("openai_responses", body, false),
        [{ role: "assistant", content: CALL }],
        "non-stream function_call is rendered"
    );
});

test("OpenAI Responses stream response.completed keeps text and function_call", () => {
    const completed = {
        type: "response.completed",
        response: {
            output: [
                {
                    type: "message",
                    content: [{ type: "output_text", text: "Checking. " }]
                },
                {
                    type: "function_call",
                    name: "get_weather",
                    arguments: '{"city":"Paris"}'
                }
            ]
        }
    };
    const text = `data: ${JSON.stringify(completed)}\n\n`;
    assert.deepEqual(
        normalizeAiResponse("openai_responses", text, true),
        [{ role: "assistant", content: `Checking. ${CALL}` }],
        "text and function_call both survive in response.completed"
    );
});
