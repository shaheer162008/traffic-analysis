import { createHash } from "node:crypto";
import { mkdir, realpath, readdir, readFile, rename, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { performance } from "node:perf_hooks";
import sharp from "sharp";
import { query } from "@/lib/db";
import { fetchS3ObjectBuffer, S3ObjectNotFoundError } from "@/lib/s3";
import { isPathWithinRoot, pipelineSnapshotRoot, resolveLocalSnapshotPath } from "@/lib/snapshot-path";

/**
 * Server-side resized WebP disk cache for immutable event snapshots (`vehicle` and `plate`).
 *
 * Design:
 * - Disk files live at `${CACHE_DIR}/${safeEventId}_${kind}_${w}.webp` (default `.cache/images`).
 * - Allowed widths: `160`, `320`, `640`, `0` (original dimensions encoded as WebP).
 * - A 5,000-entry in-memory LRU caches event image references so DB lookups are skipped on cache
 *   misses whenever the event was recently listed.
 * - Concurrent requests share in-flight S3 downloads and `sharp` encodes.
 * - Whenever an original snapshot is loaded, sibling sizes (`160`, `320`, `640` for `vehicle`;
 *   `160`, `320` for `plate`) are also materialized asynchronously from the same RAM buffer.
 * - Disk size is bounded by `IMAGE_CACHE_MAX_MB` (default `2048` MB), evicting LRU by `atimeMs`.
 */

export type ImageKind = "vehicle" | "plate" | "context";
export type ImageWidth = 0 | 160 | 320 | 640;

export const ALLOWED_IMAGE_WIDTHS = new Set<number>([0, 160, 320, 640]);

const KEY_LRU_MAX = 5_000;
const RAM_LRU_MAX_ENTRIES = 300;
const RAM_LRU_MAX_BYTES = 32 * 1024 * 1024;
const WEBP_QUALITY = 75;
const PRUNE_EVERY_WRITES = 250;

export interface EventImageKeys {
  s3Bucket: string | null;
  vehicleKey: string | null;
  plateKey: string | null;
  contextKey: string | null;
  cameraId: string | null;
  vehicleSnapshot: string | null;
  plateSnapshot: string | null;
  contextSnapshot: string | null;
}

export interface ImageTimings {
  diskMs: number;
  dbMs: number;
  snapshotMs: number;
  s3Ms: number;
  resizeMs: number;
  source: "disk" | "304" | "local" | "miss" | "inflight";
}

export type ResolvedImageResult =
  | { status: "ok"; buffer: Buffer; etag: string; contentType: string; timings: ImageTimings }
  | { status: "not-modified"; etag: string; timings: ImageTimings }
  | { status: "not-found"; timings: ImageTimings };

interface RamCacheEntry {
  buffer: Buffer;
  contentType: string;
  etag: string;
}

interface ImageCacheState {
  keyLru: Map<string, EventImageKeys | null>;
  ramLru: Map<string, RamCacheEntry>;
  ramBytes: number;
  s3Inflight: Map<string, Promise<{ buf: Buffer; s3Ms: number }>>;
  renderInflight: Map<string, Promise<{ buffer: Buffer; contentType: string } | null>>;
  dirReady: Promise<string> | null;
  dirSignature: string;
  writesSincePrune: number;
  pruning: boolean;
  tmpSeq: number;
}

interface ImageGlobals {
  __cpkImageCache?: ImageCacheState;
}
const store = globalThis as typeof globalThis & ImageGlobals;

function getState(): ImageCacheState {
  if (!store.__cpkImageCache) {
    store.__cpkImageCache = {
      keyLru: new Map(),
      ramLru: new Map(),
      ramBytes: 0,
      s3Inflight: new Map(),
      renderInflight: new Map(),
      dirReady: null,
      dirSignature: "",
      writesSincePrune: 0,
      pruning: false,
      tmpSeq: 0,
    };
  } else if (!store.__cpkImageCache.ramLru) {
    store.__cpkImageCache.ramLru = new Map();
    store.__cpkImageCache.ramBytes = 0;
  }
  return store.__cpkImageCache;
}

function detectImageContentType(buf: Buffer): string {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return "image/webp";
}

function getRamCached(cacheKey: string): RamCacheEntry | null {
  const state = getState();
  const hit = state.ramLru.get(cacheKey);
  if (!hit) return null;
  state.ramLru.delete(cacheKey);
  state.ramLru.set(cacheKey, hit);
  return hit;
}

function setRamCached(cacheKey: string, entry: RamCacheEntry): void {
  if (entry.buffer.length > 2 * 1024 * 1024) return;
  const state = getState();
  const prev = state.ramLru.get(cacheKey);
  if (prev) {
    state.ramLru.delete(cacheKey);
    state.ramBytes -= prev.buffer.length;
  }
  state.ramLru.set(cacheKey, entry);
  state.ramBytes += entry.buffer.length;
  while (state.ramLru.size > RAM_LRU_MAX_ENTRIES || state.ramBytes > RAM_LRU_MAX_BYTES) {
    const oldest = state.ramLru.entries().next().value as [string, RamCacheEntry] | undefined;
    if (!oldest) break;
    state.ramLru.delete(oldest[0]);
    state.ramBytes -= oldest[1].buffer.length;
  }
}

export function resolveCacheDir(): string {
  const configured = process.env.CACHE_DIR?.trim() || ".cache/images";
  return isAbsolute(configured) ? configured : join(process.cwd(), configured);
}

function maxCacheBytes(): number {
  const raw = Number(process.env.IMAGE_CACHE_MAX_MB);
  const mb = Number.isFinite(raw) && raw > 0 ? raw : 2048;
  return Math.floor(mb * 1024 * 1024);
}

async function ensureCacheDir(): Promise<string> {
  const state = getState();
  const dir = resolveCacheDir();
  if (!state.dirReady || state.dirSignature !== dir) {
    state.dirSignature = dir;
    state.dirReady = mkdir(dir, { recursive: true }).then(() => dir);
  }
  return state.dirReady;
}

function safeToken(eventId: string): string {
  if (/^[A-Za-z0-9_-]{1,96}$/.test(eventId)) {
    return eventId;
  }
  return createHash("sha256").update(eventId).digest("hex").slice(0, 32);
}

export function buildEtag(eventId: string, kind: ImageKind, width: ImageWidth): string {
  return `"img-${safeToken(eventId)}-${kind}-${width}"`;
}

async function cacheFilePath(eventId: string, kind: ImageKind, width: ImageWidth): Promise<string> {
  const dir = await ensureCacheDir();
  return join(dir, `${safeToken(eventId)}_${kind}_${width}.webp`);
}

/** Seeds the 5,000-entry in-memory LRU when listing detections/vehicles so `/api/images` skips DB lookups. */
export function primeEventImageKeys(
  eventId: string,
  s3Bucket: string | null | undefined,
  vehicleKey: string | null | undefined,
  plateKey: string | null | undefined,
  cameraId: string | null | undefined,
  vehicleSnapshot: string | null | undefined,
  plateSnapshot: string | null | undefined,
  contextSnapshot: string | null | undefined,
  contextKey: string | null | undefined,
): void {
  if (!eventId) return;
  const lru = getState().keyLru;
  lru.delete(eventId);
  lru.set(eventId, {
    s3Bucket: s3Bucket?.trim() || null,
    vehicleKey: vehicleKey?.trim() || null,
    plateKey: plateKey?.trim() || null,
    cameraId: cameraId?.trim() || null,
    vehicleSnapshot: vehicleSnapshot?.trim() || null,
    plateSnapshot: plateSnapshot?.trim() || null,
    contextSnapshot: contextSnapshot?.trim() || null,
    contextKey: contextKey?.trim() || null,
  });
  if (lru.size > KEY_LRU_MAX) {
    const oldest = lru.keys().next().value;
    if (oldest !== undefined) lru.delete(oldest);
  }
}

async function lookupEventKeys(eventId: string): Promise<{ keys: EventImageKeys | null; dbMs: number }> {
  const lru = getState().keyLru;
  if (lru.has(eventId)) {
    const cached = lru.get(eventId) ?? null;
    // Refresh recency
    lru.delete(eventId);
    lru.set(eventId, cached);
    return { keys: cached, dbMs: 0 };
  }

  const t0 = performance.now();
  const result = await query<{
    s3_bucket: string | null;
    vehicle_key: string | null;
    plate_key: string | null;
    context_key: string | null;
    camera_id: string | null;
    snapshot_vehicle: string | null;
    snapshot_number_plate: string | null;
    snapshot_context: string | null;
  }>(
    `SELECT v.s3_bucket, v.vehicle_key, v.plate_key, e.context_key, v.camera_id,
            e.snapshot_vehicle, e.snapshot_number_plate, e.snapshot_context
     FROM public.v_events_dashboard v
     JOIN public.events e ON e.event_id = v.event_id AND e.event_time = v.event_time
     WHERE v.event_id = $1
     ORDER BY v.event_time DESC
     LIMIT 1`,
    [eventId],
  );
  const dbMs = performance.now() - t0;
  const row = result.rows[0];
  if (!row) {
    lru.set(eventId, null);
    if (lru.size > KEY_LRU_MAX) {
      const oldest = lru.keys().next().value;
      if (oldest !== undefined) lru.delete(oldest);
    }
    return { keys: null, dbMs };
  }

  const entry: EventImageKeys = {
    s3Bucket: row.s3_bucket?.trim() || null,
    vehicleKey: row.vehicle_key?.trim() || null,
    plateKey: row.plate_key?.trim() || null,
    contextKey: row.context_key?.trim() || null,
    cameraId: row.camera_id?.trim() || null,
    vehicleSnapshot: row.snapshot_vehicle?.trim() || null,
    plateSnapshot: row.snapshot_number_plate?.trim() || null,
    contextSnapshot: row.snapshot_context?.trim() || null,
  };
  primeEventImageKeys(
    eventId,
    entry.s3Bucket,
    entry.vehicleKey,
    entry.plateKey,
    entry.cameraId,
    entry.vehicleSnapshot,
    entry.plateSnapshot,
    entry.contextSnapshot,
    entry.contextKey,
  );
  return { keys: entry, dbMs };
}

async function readLocalSnapshot(path: string, root: string): Promise<Buffer | null> {
  try {
    const [resolvedRoot, resolvedPath] = await Promise.all([realpath(root), realpath(path)]);
    if (!isPathWithinRoot(resolvedRoot, resolvedPath)) {
      throw new Error("Resolved snapshot path is outside the configured snapshot directory.");
    }
    return await readFile(resolvedPath);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function encodeImageForWidth(
  source: Buffer,
  width: ImageWidth,
): Promise<{ buffer: Buffer; contentType: string }> {
  if (width === 0) {
    return { buffer: source, contentType: detectImageContentType(source) };
  }
  const buffer = await sharp(source, { failOn: "none" })
    .rotate()
    .resize({ width, withoutEnlargement: true })
    .webp({ quality: WEBP_QUALITY, effort: 1 })
    .toBuffer();
  return { buffer, contentType: "image/webp" };
}

async function writeAtomic(targetPath: string, data: Buffer): Promise<void> {
  const state = getState();
  state.tmpSeq = (state.tmpSeq + 1) % 1_000_000;
  const tmpPath = `${targetPath}.tmp-${process.pid}-${state.tmpSeq}`;
  await writeFile(tmpPath, data);
  try {
    await rename(tmpPath, targetPath);
  } catch {
    await unlink(tmpPath).catch(() => undefined);
  }
  state.writesSincePrune += 1;
  if (state.writesSincePrune >= PRUNE_EVERY_WRITES) {
    state.writesSincePrune = 0;
    void pruneDiskCacheIfNeeded();
  }
}

/** Enforces `IMAGE_CACHE_MAX_MB` by evicting least-recently-accessed `.webp` files. */
export async function pruneDiskCacheIfNeeded(): Promise<void> {
  const state = getState();
  if (state.pruning) return;
  state.pruning = true;
  try {
    const dir = await ensureCacheDir();
    const limit = maxCacheBytes();
    const names = await readdir(dir);
    const files: Array<{ path: string; size: number; atimeMs: number }> = [];
    let totalBytes = 0;

    for (const name of names) {
      if (!name.endsWith(".webp")) continue;
      const full = join(dir, name);
      try {
        const info = await stat(full);
        if (!info.isFile()) continue;
        totalBytes += info.size;
        files.push({ path: full, size: info.size, atimeMs: info.atimeMs || info.mtimeMs });
      } catch {
        /* ignore concurrently removed files */
      }
    }

    if (totalBytes <= limit) return;
    // Evict down to 90% of cap so we don't prune on every subsequent write.
    const targetBytes = Math.floor(limit * 0.9);
    files.sort((a, b) => a.atimeMs - b.atimeMs);
    for (const file of files) {
      if (totalBytes <= targetBytes) break;
      await unlink(file.path).catch(() => undefined);
      totalBytes -= file.size;
    }
  } catch {
    /* ignore cache directory inspection errors */
  } finally {
    state.pruning = false;
  }
}

async function fetchOriginalDeduplicated(
  eventId: string,
  kind: ImageKind,
  s3Bucket: string | null,
  objectKey: string,
): Promise<{ buf: Buffer; s3Ms: number; shared: boolean }> {
  const state = getState();
  const inflightKey = `${eventId}:${kind}`;
  const existing = state.s3Inflight.get(inflightKey);
  if (existing) {
    const res = await existing;
    return { ...res, shared: true };
  }

  const promise = (async () => {
    const t0 = performance.now();
    const buf = await fetchS3ObjectBuffer(s3Bucket, objectKey);
    const s3Ms = performance.now() - t0;
    return { buf, s3Ms };
  })();

  state.s3Inflight.set(inflightKey, promise);
  try {
    const res = await promise;
    return { ...res, shared: false };
  } finally {
    state.s3Inflight.delete(inflightKey);
  }
}

export async function resolveCachedEventImage(
  eventId: string,
  kind: ImageKind,
  width: ImageWidth,
  ifNoneMatch: string | null,
): Promise<ResolvedImageResult> {
  const etag = buildEtag(eventId, kind, width);
  const renderKey = `${eventId}:${kind}:${width}`;
  const timings: ImageTimings = {
    diskMs: 0,
    dbMs: 0,
    snapshotMs: 0,
    s3Ms: 0,
    resizeMs: 0,
    source: "disk",
  };

  // 0. Check in-memory RAM LRU first (< 0.2ms, zero filesystem I/O).
  const ramHit = getRamCached(renderKey);
  if (ramHit) {
    if (ifNoneMatch && ifNoneMatch.split(",").map((s) => s.trim()).includes(etag)) {
      timings.source = "304";
      return { status: "not-modified", etag, timings };
    }
    timings.source = "disk";
    return { status: "ok", buffer: ramHit.buffer, etag, contentType: ramHit.contentType, timings };
  }

  // 1. Check disk cache next (skips PostgreSQL, S3, and sharp on hit!).
  const filePath = await cacheFilePath(eventId, kind, width);
  const tDisk0 = performance.now();
  try {
    if (ifNoneMatch && ifNoneMatch.split(",").map((s) => s.trim()).includes(etag)) {
      await stat(filePath);
      timings.diskMs = performance.now() - tDisk0;
      timings.source = "304";
      const now = new Date();
      void utimes(filePath, now, now).catch(() => undefined);
      return { status: "not-modified", etag, timings };
    }

    const cachedBytes = await readFile(filePath);
    const contentType = width === 0 ? detectImageContentType(cachedBytes) : "image/webp";
    setRamCached(renderKey, { buffer: cachedBytes, contentType, etag });
    timings.diskMs = performance.now() - tDisk0;
    timings.source = "disk";
    const now = new Date();
    void utimes(filePath, now, now).catch(() => undefined);
    return { status: "ok", buffer: cachedBytes, etag, contentType, timings };
  } catch {
    timings.diskMs = performance.now() - tDisk0;
  }

  // 2. Cache miss: resolve object key from 5,000-entry LRU or single parameterized DB lookup.
  const { keys, dbMs } = await lookupEventKeys(eventId);
  timings.dbMs = dbMs;
  const objectKey =
    kind === "vehicle" ? keys?.vehicleKey : kind === "plate" ? keys?.plateKey : keys?.contextKey;
  const snapshotName =
    kind === "vehicle" ? keys?.vehicleSnapshot : kind === "plate" ? keys?.plateSnapshot : keys?.contextSnapshot;
  const snapshotRoot = pipelineSnapshotRoot();
  const snapshotPath = resolveLocalSnapshotPath(snapshotRoot, keys?.cameraId ?? null, snapshotName ?? null);
  if (!keys || (!snapshotPath && !objectKey)) {
    timings.source = "miss";
    return { status: "not-found", timings };
  }

  // 3. Deduplicate concurrent renders for `(eventId, kind, width)`.
  const state = getState();
  const existingRender = state.renderInflight.get(renderKey);
  if (existingRender) {
    try {
      const rendered = await existingRender;
      if (!rendered) return { status: "not-found", timings };
      timings.source = "inflight";
      return { status: "ok", buffer: rendered.buffer, etag, contentType: rendered.contentType, timings };
    } catch (error) {
      if (error instanceof S3ObjectNotFoundError) {
        return { status: "not-found", timings };
      }
      throw error;
    }
  }

  const renderPromise = (async () => {
    let rawBuffer: Buffer | null = null;
    if (snapshotPath) {
      const tSnapshot0 = performance.now();
      rawBuffer = await readLocalSnapshot(snapshotPath, snapshotRoot);
      timings.snapshotMs = performance.now() - tSnapshot0;
      if (rawBuffer) timings.source = "local";
    }
    if (!rawBuffer && objectKey) {
      const { buf, s3Ms, shared } = await fetchOriginalDeduplicated(
        eventId,
        kind,
        keys.s3Bucket,
        objectKey,
      );
      rawBuffer = buf;
      timings.s3Ms = s3Ms;
      timings.source = shared ? "inflight" : "miss";
    }
    if (!rawBuffer) return null;

    const tResize0 = performance.now();
    const encoded = await encodeImageForWidth(rawBuffer, width);
    timings.resizeMs = performance.now() - tResize0;

    setRamCached(renderKey, { buffer: encoded.buffer, contentType: encoded.contentType, etag });
    void writeAtomic(filePath, encoded.buffer).catch(() => undefined);
    return encoded;
  })();

  state.renderInflight.set(renderKey, renderPromise);
  try {
    const rendered = await renderPromise;
    if (!rendered) {
      timings.source = "miss";
      return { status: "not-found", timings };
    }
    return { status: "ok", buffer: rendered.buffer, etag, contentType: rendered.contentType, timings };
  } catch (error) {
    if (error instanceof S3ObjectNotFoundError) {
      return { status: "not-found", timings };
    }
    throw error;
  } finally {
    state.renderInflight.delete(renderKey);
  }
}

/**
 * Fire-and-forget warm-up invoked when a new detection arrives on `LISTEN/NOTIFY` SSE.
 * Pre-populates only `vehicle` (w=160) into RAM and native disk cache.
 */
export function warmEventThumbnails(eventId: string): void {
  if (!eventId) return;
  void (async () => {
    try {
      const { keys } = await lookupEventKeys(eventId);
      if (!keys) return;
      if (keys.vehicleKey || keys.vehicleSnapshot) {
        await resolveCachedEventImage(eventId, "vehicle", 160, null);
      }
    } catch {
      /* never surface background warm-up errors */
    }
  })();
}

/** Clears in-memory and on-disk image caches (called on admin database purge). */
export async function clearAllImageCaches(options: { deleteSnapshots?: boolean } = {}): Promise<void> {
  const state = getState();
  state.keyLru.clear();
  state.ramLru.clear();
  state.ramBytes = 0;

  try {
    const dir = await ensureCacheDir();
    const names = await readdir(dir);
    await Promise.all(
      names
        .filter((name) => name.endsWith(".webp") || name.includes(".tmp-"))
        .map((name) => unlink(join(dir, name)).catch(() => undefined)),
    );
  } catch {
    /* ignore cache directory cleanup failures */
  }

  if (options.deleteSnapshots) {
    try {
      const root = pipelineSnapshotRoot();
      const names = await readdir(root);
      await Promise.all(
        names
          .filter((name) => /\.(?:png|jpe?g)$/i.test(name))
          .map((name) => unlink(join(root, name)).catch(() => undefined)),
      );
    } catch {
      /* ignore snapshot cleanup failures */
    }
  }
}
