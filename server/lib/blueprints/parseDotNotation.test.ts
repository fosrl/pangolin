import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_ARRAY_INDEX, setNestedProperty } from "./parseDotNotation";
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
        "80",
        "normal paths still work"
    );
});

test("Docker label array index is capped", () => {
    for (const path of [
        "resources.app.targets[1000000].hostname",
        "resources.app.targets[99999999]",
        `resources.app.auth.sso-users[${MAX_ARRAY_INDEX + 1}]`
    ]) {
        const obj: any = {};
        assert.equal(setNestedProperty(obj, path, "x"), false, path);
        assert.deepEqual(obj, {}, `${path} leaves the object untouched`);
    }

    const obj: any = {};
    assert.equal(
        setNestedProperty(
            obj,
            `resources.app.targets[${MAX_ARRAY_INDEX}].port`,
            "80"
        ),
        true
    );
    assert.equal(obj.resources.app.targets.length, MAX_ARRAY_INDEX + 1);
    assert.equal(obj.resources.app.targets[MAX_ARRAY_INDEX].port, "80");
});
