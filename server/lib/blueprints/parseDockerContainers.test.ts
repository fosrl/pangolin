import { test } from "node:test";
import assert from "node:assert/strict";
import { processContainerLabels } from "./parseDockerContainers";

// A container that sets one target on the shared resource "app"
function container(name: string, targetIndex: number) {
    return {
        id: name,
        name,
        image: "nginx",
        state: "running",
        status: "",
        ports: null,
        created: 0,
        networks: {},
        hostname: name,
        labels: {
            [`pangolin.public-resources.app.targets[${targetIndex}].path`]: `/${name}`
        }
    };
}

// The merged target list, reduced to each entry's hostname
function targetHostnames(containers: ReturnType<typeof container>[]) {
    const { targets } =
        processContainerLabels(containers)["public-resources"].app;
    return targets!.map((target) => target && target.hostname);
}

// The apply step only deletes stored targets past the end of this list, so
// extra entries leave a removed container's target behind.
test("containers sharing a resource add no extra target entries", () => {
    const containers = ["a", "b", "c", "d", "e"].map(container);

    assert.deepEqual(targetHostnames(containers), ["a", "b", "c", "d", "e"]);
});

test("the target list does not depend on container order", () => {
    const containers = ["a", "b", "c", "d", "e"].map(container).reverse();

    assert.deepEqual(targetHostnames(containers), ["a", "b", "c", "d", "e"]);
});

// Targets are matched to stored rows by position, so a gap must keep its place
test("unused target indexes are null", () => {
    assert.deepEqual(targetHostnames([container("c", 3), container("a", 1)]), [
        null,
        "a",
        null,
        "c"
    ]);
});
