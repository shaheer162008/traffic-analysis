import { isAbsolute, relative, resolve, sep } from "node:path";

const SAFE_CAMERA_ID = /^[A-Za-z0-9._-]{1,64}$/;
const SAFE_SNAPSHOT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,255}\.(?:png|jpe?g)$/i;

export function pipelineSnapshotRoot(
  cwd = process.cwd(),
  configured = process.env.PIPELINE_SNAPSHOT_ROOT,
): string {
  const value = configured?.trim();
  return value
    ? resolve(isAbsolute(value) ? value : resolve(cwd, value))
    : resolve(cwd, "..", "output", "snapshots");
}

export function resolveLocalSnapshotPath(
  root: string,
  cameraId: string | null,
  filename: string | null,
): string | null {
  if (
    !cameraId ||
    cameraId === "." ||
    cameraId === ".." ||
    !SAFE_CAMERA_ID.test(cameraId) ||
    !filename ||
    !SAFE_SNAPSHOT_NAME.test(filename)
  ) {
    return null;
  }

  const resolvedRoot = resolve(root);
  const candidate = resolve(resolvedRoot, filename);
  return isPathWithinRoot(resolvedRoot, candidate) ? candidate : null;
}

export function isPathWithinRoot(root: string, candidate: string): boolean {
  const pathFromRoot = relative(resolve(root), resolve(candidate));
  return pathFromRoot === "" || (!isAbsolute(pathFromRoot) && pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`));
}
