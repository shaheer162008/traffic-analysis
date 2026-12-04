"use client";

import { faUpRightFromSquare } from "@fortawesome/free-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { Drawer } from "@/components/ui/Drawer";
import type { Detection } from "@/types";
import { PLATE_OUTCOME_LABELS, VEHICLE_TYPE_LABELS } from "@/lib/constants";
import { formatDateTime } from "@/lib/utils";
import { ConfidenceCell } from "./ConfidenceCell";
import { PlateTag } from "./PlateTag";
import { VehicleThumbnail } from "./VehicleThumbnail";

interface DetectionDetailDrawerProps {
  detection: Detection | null;
  onClose: () => void;
}

const PENDING = "Not analysed yet";

export function DetectionDetailDrawer({ detection, onClose }: DetectionDetailDrawerProps) {
  return (
    <Drawer open={detection !== null} onClose={onClose} title="Detection details">
      {detection && (
        <div className="space-y-5">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted">Vehicle snapshot</span>
              {detection.hasVehicleImage && (
                <a
                  href={`/api/images/${encodeURIComponent(detection.id)}/vehicle?w=0`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                >
                  Full resolution
                  <FontAwesomeIcon icon={faUpRightFromSquare} className="text-[10px]" />
                </a>
              )}
            </div>
            <VehicleThumbnail
              type={detection.vehicleType}
              eventId={detection.id}
              hasImage={detection.hasVehicleImage}
              kind="vehicle"
              size={640}
              natural
            />
          </div>

          {detection.hasContextImage && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted">Annotated camera frame</span>
                <a
                  href={`/api/images/${encodeURIComponent(detection.id)}/context?w=0`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                >
                  Full resolution
                  <FontAwesomeIcon icon={faUpRightFromSquare} className="text-[10px]" />
                </a>
              </div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/api/images/${encodeURIComponent(detection.id)}/context?w=640`}
                alt="Full camera frame annotated with the detected vehicle box"
                loading="lazy"
                className="max-h-[70vh] w-full rounded-md border border-line bg-canvas object-contain"
              />
            </div>
          )}

          <div className="rounded-md border border-line bg-subtle p-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <span className="block text-xs text-muted">License plate</span>
                <div className="mt-1">
                  {detection.hasPlate && detection.plate ? (
                    <PlateTag plate={detection.plate} />
                  ) : (
                    <span className="text-sm text-muted">{PLATE_OUTCOME_LABELS[detection.plateStatus]}</span>
                  )}
                </div>
                {detection.hasPlate && (
                  <p className="mt-1 text-xs text-muted">
                    Read confidence <ConfidenceCell value={detection.confidence} />
                  </p>
                )}
                {!detection.hasPlate && detection.plateDetectionConfidence !== null && (
                  <p className="mt-1 text-xs text-muted">
                    Plate detection score <ConfidenceCell value={detection.plateDetectionConfidence} />
                  </p>
                )}
                {!detection.hasPlate && (
                  <p className="mt-1 max-w-64 text-xs text-muted">
                    {detection.plateStatus === "detected_unreadable"
                      ? "A plate-shaped region was detected, but its characters could not be read."
                      : detection.plateStatus === "no_plate_found"
                        ? "No plate was detected in the analyzed frames; this does not prove the vehicle has no plate."
                        : "The available view was insufficient to assess the plate."}
                  </p>
                )}
              </div>
              {detection.hasPlateImage ? (
                <a
                  href={`/api/images/${encodeURIComponent(detection.id)}/plate?w=0`}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Open full-size plate crop"
                >
                  <VehicleThumbnail
                    type={detection.vehicleType}
                    eventId={detection.id}
                    hasImage
                    kind="plate"
                    size={320}
                    priority
                    alt={detection.plate ? `Plate ${detection.plate} crop` : "Plate crop"}
                    className="h-16 w-44 rounded-md"
                  />
                </a>
              ) : (
                <span className="rounded border border-line bg-surface px-2.5 py-2 text-xs text-muted">
                  No plate crop
                </span>
              )}
            </div>
          </div>

          <dl className="divide-y divide-line text-sm">
            {[
              ["Detection ID", detection.id],
              ["Vehicle type", VEHICLE_TYPE_LABELS[detection.vehicleType] ?? detection.vehicleType],
              ["Make and model", detection.make ?? PENDING],
              ["Colour", detection.color ?? PENDING],
              ["Camera", `${detection.cameraId} · ${detection.cameraName}`],
              ["Location", detection.location === "Location unavailable" ? "—" : detection.location],
              ["Detected at", formatDateTime(detection.detectedAt)],
            ].map(([label, value]) => (
              <div key={label} className="flex justify-between gap-4 py-2.5">
                <dt className="text-muted">{label}</dt>
                <dd className="text-right font-medium">{value}</dd>
              </div>
            ))}
          </dl>
          {(detection.makeConfidence !== null ||
            detection.modelConfidence !== null ||
            detection.colorConfidence !== null) && (
            <section className="rounded-md border border-line bg-subtle p-3">
              <h3 className="text-xs font-medium text-muted">Model scores · estimates, not accuracy guarantees</h3>
              <dl className="mt-2 space-y-1.5 text-sm">
                {[
                  ["Make score", detection.makeConfidence],
                  ["Model score", detection.modelConfidence],
                  ["Colour score", detection.colorConfidence],
                ]
                  .filter((entry): entry is [string, number] => entry[1] !== null)
                  .map(([label, value]) => (
                    <div key={label} className="flex justify-between gap-4">
                      <dt className="text-muted">{label}</dt>
                      <dd className="font-medium">{value.toFixed(1)}%</dd>
                    </div>
                  ))}
              </dl>
            </section>
          )}
        </div>
      )}
    </Drawer>
  );
}
