import assert from "node:assert/strict";
import test from "node:test";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { isPathWithinRoot, pipelineSnapshotRoot, resolveLocalSnapshotPath } from "../src/lib/snapshot-path.ts";

test("snapshot root defaults to the flat shared snapshots folder", () => {
  const cwd = resolve("workspace", "next.js");
  assert.equal(
    pipelineSnapshotRoot(cwd, ""),
    resolve(cwd, "..", "output", "snapshots"),
  );
});

test("local snapshot paths stay inside the shared snapshot root", () => {
  const root = resolve(tmpdir(), "snapshot-root");
  assert.equal(
    resolveLocalSnapshotPath(root, "CAM-00001", "vehicle_20261130_ABCDEFGH.png"),
    join(root, "vehicle_20261130_ABCDEFGH.png"),
  );
  assert.equal(
    resolveLocalSnapshotPath(root, "CAM-00001", "context_20261130_ABCDEFGH.jpg"),
    join(root, "context_20261130_ABCDEFGH.jpg"),
  );
  assert.equal(resolveLocalSnapshotPath(root, "..", "vehicle.png"), null);
  assert.equal(resolveLocalSnapshotPath(root, "CAM-00001", "..\\secret.png"), null);
  assert.equal(isPathWithinRoot(root, resolve(root, "vehicle.png")), true);
  assert.equal(isPathWithinRoot(root, resolve(root, "..", "secret.png")), false);
});
