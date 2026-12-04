import type { Camera, PipelineStream } from "@/types";

/** Prefer a running stream for each camera; when none is running, keep the last status. */
export function indexStreamsByCamera(streams: readonly PipelineStream[]): Map<string, PipelineStream> {
  const indexed = new Map<string, PipelineStream>();
  for (const stream of streams) {
    const current = indexed.get(stream.camera_id);
    if (!current || stream.status?.state === "running" || current.status?.state !== "running") {
      indexed.set(stream.camera_id, stream);
    }
  }
  return indexed;
}

/** Camera number from an id like "CAM-07" (-> 7). Ids without digits sort last. */
export function cameraNumber(camera: Camera): number {
  const digits = camera.id.replace(/\D/g, "");
  return digits ? Number(digits) : Number.POSITIVE_INFINITY;
}

/** Ascending by camera number (CAM-01, CAM-02, ... CAM-10); ties fall back to id. */
export function sortByCameraNumber(cameras: readonly Camera[]): Camera[] {
  return [...cameras].sort((a, b) => cameraNumber(a) - cameraNumber(b) || a.id.localeCompare(b.id));
}
