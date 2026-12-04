import assert from "node:assert/strict";
import test from "node:test";
import { indexStreamsByCamera } from "../src/lib/cameras.ts";
import { createStreamSchema, sanitizeStatus, streamIdSchema } from "../src/lib/pipeline.ts";

test("live camera stream index keeps one stream for each camera ID", () => {
  const streams = [
    { id: "old-stream", name: "Old", camera_id: "CAM-00001", loop: false, plate_format: "GENERAL" as const, source: { type: "file" as const } },
    { id: "active-stream", name: "Active", camera_id: "CAM-00001", loop: false, plate_format: "GENERAL" as const, source: { type: "rtsp" as const } },
  ];

  const indexed = indexStreamsByCamera(streams);

  assert.equal(indexed.size, 1);
  assert.equal(indexed.get("CAM-00001")?.id, "active-stream");
});

test("live camera stream index prefers a running stream over a stopped duplicate", () => {
  const streams = [
    { id: "running-stream", name: "Running", camera_id: "CAM-00001", loop: false, plate_format: "GENERAL" as const, source: { type: "rtsp" as const }, status: { state: "running" as const } },
    { id: "stopped-stream", name: "Stopped", camera_id: "CAM-00001", loop: false, plate_format: "GENERAL" as const, source: { type: "rtsp" as const }, status: { state: "stopped" as const } },
  ];

  const indexed = indexStreamsByCamera(streams);

  assert.equal(indexed.get("CAM-00001")?.id, "running-stream");
});

test("pipeline stream IDs accept real camera IDs but reject path separators", () => {
  assert.equal(streamIdSchema.safeParse("PAKISTAN-TEST-01").success, true);
  assert.equal(streamIdSchema.safeParse("CAM.WEST_01").success, true);
  assert.equal(streamIdSchema.safeParse("../other").success, false);
});

test("pipeline status preserves the reconnecting state for the live camera UI", () => {
  assert.equal(sanitizeStatus({ state: "reconnecting" }).state, "reconnecting");
});

test("standalone streams reject unsupported plate formats before calling Pipeline 1", () => {
  const payload = {
    name: "test",
    camera_id: "CAM-01",
    location: "test",
    loop: false,
    source: { type: "rtsp", url: "rtsp://camera/stream" },
  };

  assert.equal(createStreamSchema.safeParse({ ...payload, plate_format: "GENERAL" }).success, true);
  assert.equal(createStreamSchema.safeParse({ ...payload, plate_format: "PAKISTAN" }).success, false);
});
