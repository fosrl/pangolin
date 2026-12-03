import { test } from "node:test";
import assert from "node:assert/strict";
import {
    outboundAddressBlockReason,
    outboundHostBlockReason
} from "./outboundAddress";

const selfHosted = { allowPrivate: true, reservedHostnames: ["pangolin"] };
const saas = { allowPrivate: false, reservedHostnames: ["pangolin"] };

test("outbound address", () => {
    const alwaysBlocked = [
        "127.0.0.1",
        "::1",
        "0.0.0.0",
        "::",
        "169.254.169.254",
        "fe80::1",
        "::ffff:169.254.169.254",
        "::ffff:127.0.0.1",
        "224.0.0.1",
        "255.255.255.255"
    ];
    for (const a of alwaysBlocked) {
        assert.equal(
            outboundAddressBlockReason(a, selfHosted) !== null,
            true,
            `${a} blocked self-hosted`
        );
        assert.equal(
            outboundAddressBlockReason(a, saas) !== null,
            true,
            `${a} blocked saas`
        );
    }
    const privateAddrs = [
        "10.0.0.1",
        "172.17.0.1",
        "192.168.1.5",
        "fd00::1",
        "100.89.0.1"
    ];
    for (const a of privateAddrs) {
        assert.equal(
            outboundAddressBlockReason(a, selfHosted),
            null,
            `${a} allowed self-hosted`
        );
        assert.equal(
            outboundAddressBlockReason(a, saas) !== null,
            true,
            `${a} blocked saas`
        );
    }
    for (const a of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) {
        assert.equal(outboundAddressBlockReason(a, saas), null, `${a} allowed`);
    }
});

test("outbound host", () => {
    for (const h of [
        "localhost",
        "a.localhost",
        "pangolin",
        "api.pangolin",
        "PANGOLIN.",
        "127.0.0.1",
        "[::1]",
        "2130706433"
    ]) {
        assert.equal(
            outboundHostBlockReason(h, selfHosted) !== null,
            true,
            `${h} blocked`
        );
    }
    for (const h of [
        "api.openai.com",
        "ollama",
        "pangolin.net",
        "my-pangolin"
    ]) {
        assert.equal(
            outboundHostBlockReason(h, selfHosted),
            null,
            `${h} allowed before DNS`
        );
    }
});
