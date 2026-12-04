import assert from "node:assert/strict";
import test from "node:test";
import { matchesFlaggedVehicle } from "../src/lib/flag-matcher.ts";
import type { Detection, FlaggedVehicle } from "../src/types/index.ts";

const BASE_DETECTION: Detection = {
  id: "20261204_TEST0001",
  plate: "BKL-2847",
  hasPlate: true,
  plateStatus: "read",
  vehicleType: "car",
  make: "Toyota Corolla",
  color: "white",
  makeConfidence: 92,
  modelConfidence: 88,
  colorConfidence: 95,
  analysisStatus: "done",
  cameraId: "CAMERA-001",
  cameraName: "Main Gate",
  location: "Karachi",
  detectedAt: "2026-12-04T15:00:00.000Z",
  confidence: 94,
  plateDetectionConfidence: 91,
  hasVehicleImage: true,
  hasPlateImage: true,
  hasContextImage: true,
};

const BASE_FLAG: FlaggedVehicle = {
  id: "flag-1",
  title: "Stolen White Corolla",
  plateNorm: null,
  vehicleType: "car",
  color: "white",
  make: "Toyota",
  model: "Corolla",
  severity: "high",
  note: "FIR #412",
  isActive: true,
  createdAt: "2026-12-04T14:00:00.000Z",
};

test("matchesFlaggedVehicle matches by huliya (type + color + make/model) even without plate", () => {
  assert.equal(matchesFlaggedVehicle(BASE_FLAG, BASE_DETECTION), true);
  assert.equal(matchesFlaggedVehicle(BASE_FLAG, { ...BASE_DETECTION, color: "black" }), false);
  assert.equal(matchesFlaggedVehicle(BASE_FLAG, { ...BASE_DETECTION, make: "Honda Civic" }), false);
  assert.equal(matchesFlaggedVehicle({ ...BASE_FLAG, isActive: false }, BASE_DETECTION), false);
});

test("matchesFlaggedVehicle matches by partial or OCR-folded plate", () => {
  const plateOnly: FlaggedVehicle = {
    ...BASE_FLAG,
    vehicleType: null,
    color: null,
    make: null,
    model: null,
    plateNorm: "8KL2847",
  };
  assert.equal(matchesFlaggedVehicle(plateOnly, BASE_DETECTION), true);
  assert.equal(matchesFlaggedVehicle(plateOnly, { ...BASE_DETECTION, hasPlate: false, plate: "" }), false);
});
