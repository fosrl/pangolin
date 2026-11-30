import { test } from "node:test";
import assert from "node:assert/strict";
import { setNestedProperty } from "./parseDotNotation";
import { processContainerLabels } from "./parseDockerContainers";

test("Docker label prototype pollution", () => {
    const paths = [
        "resources.__proto__.polluted.orgId",
        "resources.app.__proto__.polluted",
        "resources.app.constructor.prototype.polluted",
        "resources.__proto__[0].polluted",
        "__proto__.polluted"
    ];
    for (const path of paths) {
        setNestedProperty({}, path, "x");
        assert.equal(
            ({} as any).polluted,
            undefined,
            `${path} does not reach Object.prototype`
        );
    }

    processContainerLabels([
        {
            id: "c",
            name: "c",
            image: "i",
            state: "running",
            status: "",
            ports: null,
            created: 0,
            networks: {},
            hostname: "c",
            labels: {
                "pangolin.public-resources.__proto__.apiKeyOrg.orgId": "x",
                "pangolin.private-resources.app.__proto__.apiKeyOrg.orgId": "x"
            }
        }
    ]);
    assert.equal(
        ({} as any).apiKeyOrg,
        undefined,
        "container labels cannot set Object.prototype.apiKeyOrg"
    );

    const ok: any = {};
    setNestedProperty(ok, "resources.app.targets[0].port", "80");
    assert.equal(
        ok.resources.app.targets[0].port,
        80,
        "normal paths still work"
    );
});
