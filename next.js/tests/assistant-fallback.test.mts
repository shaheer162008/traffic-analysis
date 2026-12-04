import assert from "node:assert/strict";
import test from "node:test";
import {
  canHandleDeterministically,
  extractLocalAssistantFilters,
} from "../src/lib/local-assistant-fallback.ts";
import {
  hasSubstantiveFilter,
  validateAndNormalizeAiFilters,
  type CameraRef,
} from "../src/lib/ai-search-core.ts";

const NOW = new Date("2026-12-02T12:00:00.000Z");
const CAMERAS: CameraRef[] = [
  { id: "CAM-00001", name: "Karsaz Junction", location: "Shahrah-e-Faisal, Karsaz" },
  { id: "CAM-00002", name: "Clifton Bridge", location: "Do Talwar, Clifton" },
];

test("local fallback extracts common Roman Urdu vehicle, colour, count and date filters", () => {
  const raw = extractLocalAssistantFilters("aaj safed car kitni aayin?", NOW, CAMERAS);
  assert.ok(raw);

  const filters = validateAndNormalizeAiFilters(raw, CAMERAS);
  assert.equal(filters.intent, "count");
  assert.equal(filters.language, "roman_urdu");
  assert.deepEqual(filters.vehicleTypes, ["car"]);
  assert.deepEqual(filters.colours, ["white"]);
  assert.equal(filters.from, "2026-12-01T19:00:00.000Z");
  assert.equal(filters.to, "2026-12-02T19:00:00.000Z");
});

test("local fallback recognizes plate timelines and uniquely matched cameras", () => {
  const raw = extractLocalAssistantFilters(
    "timeline of exact plate HR26CQ6869 at Clifton Bridge",
    NOW,
    CAMERAS,
  );
  assert.ok(raw);

  const filters = validateAndNormalizeAiFilters(raw, CAMERAS);
  assert.equal(filters.intent, "timeline_of_plate");
  assert.equal(filters.plate, "HR26CQ6869");
  assert.equal(filters.plateMode, "exact");
  assert.equal(filters.camera, "CAM-00002");
});

test("local fallback does not mistake a camera ID for a license plate", () => {
  const raw = extractLocalAssistantFilters("show cars on CAM-00001 today", NOW, CAMERAS);
  assert.ok(raw);

  const filters = validateAndNormalizeAiFilters(raw, CAMERAS);
  assert.equal(filters.plate, undefined);
  assert.deepEqual(filters.vehicleTypes, ["car"]);
  assert.equal(filters.camera, "CAM-00001");
});

test("local fallback carries filters through a Roman Urdu follow-up", () => {
  const previous = validateAndNormalizeAiFilters(
    {
      intent: "search",
      language: "en",
      follow_up: false,
      vehicle_type: ["rickshaw"],
      from: "2026-12-01",
      to: "2026-12-01",
    },
    CAMERAS,
  );
  const raw = extractLocalAssistantFilters("unmein se bina plate wali dikhao", NOW, CAMERAS);
  assert.ok(raw);

  const filters = validateAndNormalizeAiFilters(raw, CAMERAS, previous);
  assert.equal(filters.followUp, true);
  assert.equal(filters.hasPlate, false);
  assert.deepEqual(filters.vehicleTypes, ["rickshaw"]);
  assert.equal(filters.from, previous.from);
});

test("local fallback does not invent filters for unrelated or unsupported-date text", () => {
  const raw = extractLocalAssistantFilters("what is the weather tomorrow?", NOW, CAMERAS);
  assert.equal(raw, null);

  const unrelated = extractLocalAssistantFilters("hello there", NOW, CAMERAS);
  assert.ok(unrelated);
  assert.equal(hasSubstantiveFilter(validateAndNormalizeAiFilters(unrelated, CAMERAS)), false);
});

test("canHandleDeterministically routes simple plate/filter queries directly and defers complex NL to AI", () => {
  const plateHit = canHandleDeterministically("ABC-123", NOW, CAMERAS, false);
  assert.ok(plateHit);
  assert.equal(plateHit.plate, "ABC-123");

  const simpleHit = canHandleDeterministically("white car today", NOW, CAMERAS, false);
  assert.ok(simpleHit);
  assert.deepEqual(simpleHit.vehicle_type, ["car"]);
  assert.deepEqual(simpleHit.colour, ["white"]);

  const lastHourHit = canHandleDeterministically("cars last hour", NOW, CAMERAS, false);
  assert.ok(lastHourHit);
  assert.ok(lastHourHit.from);

  const complexMiss = canHandleDeterministically("mujhe suspect wali suspicious gaariyan dikhao jo signal tor kar gayi", NOW, CAMERAS, false);
  assert.equal(complexMiss, null);

  const followUpMiss = canHandleDeterministically("white car today", NOW, CAMERAS, true);
  assert.equal(followUpMiss, null);
});
