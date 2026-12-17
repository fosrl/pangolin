import { test } from "node:test";
import assert from "node:assert/strict";
import { resolvePrivateResourcePorts } from "./privateResourcePorts";
import { PrivateResourceSchema } from "./types";

function ports(overrides: Record<string, unknown>) {
    return resolvePrivateResourcePorts(
        PrivateResourceSchema.parse({
            name: "Resource",
            sites: ["site"],
            destination: "10.0.0.5",
            ...overrides
        })
    );
}

test("ssh only opens the ssh port", () => {
    const closed = { udpPortRangeString: "", disableIcmp: true };
    assert.deepEqual(ports({ mode: "ssh" }), {
        tcpPortRangeString: "22",
        ...closed
    });
    assert.deepEqual(ports({ mode: "ssh", "destination-port": 2222 }), {
        tcpPortRangeString: "2222",
        ...closed
    });
    assert.deepEqual(
        ports({ mode: "ssh", "tcp-ports": "*", "udp-ports": "*" }),
        { tcpPortRangeString: "22", ...closed },
        "port ranges in the blueprint are ignored"
    );
    assert.deepEqual(ports({ mode: "ssh", destination: undefined }), {
        tcpPortRangeString: "22",
        ...closed
    });
});

test("the other modes keep their ports", () => {
    for (const mode of ["http", "inference"]) {
        assert.deepEqual(ports({ mode }), {
            tcpPortRangeString: "443,80",
            udpPortRangeString: "",
            disableIcmp: true
        });
    }
    assert.deepEqual(ports({ mode: "gateway", "tcp-ports": "22" }), {
        tcpPortRangeString: "*",
        udpPortRangeString: "*",
        disableIcmp: false
    });
    assert.deepEqual(
        ports({
            mode: "host",
            "tcp-ports": "80,443",
            "udp-ports": "53",
            "disable-icmp": true
        }),
        {
            tcpPortRangeString: "80,443",
            udpPortRangeString: "53",
            disableIcmp: true
        }
    );
    assert.deepEqual(ports({ mode: "cidr", destination: "10.0.0.0/24" }), {
        tcpPortRangeString: "*",
        udpPortRangeString: "*",
        disableIcmp: false
    });
});
