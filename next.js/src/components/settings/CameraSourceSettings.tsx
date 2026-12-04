"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { faPen, faPlay, faPlus, faStop, faTrashCan, faVideoSlash } from "@fortawesome/free-solid-svg-icons";
import type { Camera } from "@/types";
import { Badge } from "@/components/ui/StatusBadge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { LoadingState } from "@/components/ui/LoadingState";
import { Modal } from "@/components/ui/Modal";
import { Toggle } from "@/components/ui/Toggle";
import { SettingsSection } from "./SettingsSection";

interface CameraSource {
  camera_id: string;
  name: string;
  location: string | null;
  source_type: string;
  enabled: boolean;
  pipeline_id: number;
  instance_id: number;
  rtsp_configured: boolean;
  runtime_state: string | null;
  fps: number | null;
  last_error?: string | null;
}

interface CameraDraft {
  camera_id: string;
  name: string;
  location: string;
  rtsp_url: string;
  enabled: boolean;
}

type RemoveTarget =
  | { scope: "one"; cameraId: string; name: string }
  | { scope: "all" };

const EMPTY_DRAFT: CameraDraft = {
  camera_id: "",
  name: "",
  location: "",
  rtsp_url: "",
  enabled: true,
};

function suggestNextCameraId(existing: CameraSource[]): string {
  const used = new Set(existing.map((c) => c.camera_id.toUpperCase()));
  for (let i = 1; i <= 999; i += 1) {
    const candidate = `CAMERA-${String(i).padStart(3, "0")}`;
    if (!used.has(candidate)) return candidate;
  }
  return `CAMERA-${existing.length + 1}`;
}

async function responseError(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string };
    return body.error ?? fallback;
  } catch {
    return fallback;
  }
}

export function CameraSourceSettings({ initialCameras, isAdmin }: { initialCameras: Camera[]; isAdmin: boolean }) {
  const router = useRouter();
  const [cameras, setCameras] = useState<CameraSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<CameraSource | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [draft, setDraft] = useState<CameraDraft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<RemoveTarget | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const loadCameras = useCallback(async () => {
    try {
      const response = await fetch("/api/cameras", { cache: "no-store" });
      if (!response.ok) throw new Error(await responseError(response, "Could not load camera settings."));
      const body = (await response.json()) as { cameras?: CameraSource[] };
      setCameras(body.cameras ?? []);
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Could not load camera settings.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCameras();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadCameras();
    }, 2_500);
    return () => window.clearInterval(timer);
  }, [loadCameras]);

  const notifyCameraChange = () => {
    window.dispatchEvent(new Event("cpk:cameras-changed"));
    router.refresh();
  };

  const openNew = () => {
    const suggestedId = suggestNextCameraId(cameras);
    setEditing(null);
    setDraft({ ...EMPTY_DRAFT, camera_id: suggestedId, name: suggestedId });
    setFormError(null);
    setModalOpen(true);
  };

  const openEdit = (camera: CameraSource) => {
    setEditing(camera);
    setDraft({
      camera_id: camera.camera_id,
      name: camera.name,
      location: camera.location ?? "",
      rtsp_url: "",
      enabled: camera.enabled,
    });
    setFormError(null);
    setModalOpen(true);
  };

  const toggleEnabled = async (camera: CameraSource) => {
    if (!isAdmin || togglingId) return;
    const nextEnabled = !camera.enabled;
    setTogglingId(camera.camera_id);
    setLoadError(null);
    setCameras((current) =>
      current.map((item) =>
        item.camera_id === camera.camera_id
          ? {
              ...item,
              enabled: nextEnabled,
              runtime_state: nextEnabled ? "starting" : "stopped",
              fps: nextEnabled ? item.fps : 0,
              last_error: null,
            }
          : item,
      ),
    );
    try {
      const response = await fetch(`/api/cameras/${encodeURIComponent(camera.camera_id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (!response.ok) {
        setLoadError(await responseError(response, "Could not update camera state."));
      }
      await loadCameras();
      notifyCameraChange();
    } catch {
      setLoadError("Could not update camera state.");
      await loadCameras();
    } finally {
      setTogglingId(null);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setFormError(null);
    try {
      const payload: Record<string, unknown> = {
        name: draft.name.trim(),
        location: draft.location.trim(),
        enabled: draft.enabled,
        pipeline_id: editing?.pipeline_id ?? 1,
        instance_id: editing?.instance_id ?? 1,
      };
      if (draft.rtsp_url.trim()) payload.rtsp_url = draft.rtsp_url.trim();
      const response = await fetch(
        editing ? `/api/cameras/${encodeURIComponent(editing.camera_id)}` : "/api/cameras",
        {
          method: editing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(editing ? payload : { ...payload, camera_id: draft.camera_id.trim() }),
        },
      );
      if (!response.ok) {
        setFormError(await responseError(response, "Could not save camera settings."));
        return;
      }
      setEditing(null);
      setModalOpen(false);
      await loadCameras();
      notifyCameraChange();
    } catch {
      setFormError("Could not save camera settings.");
    } finally {
      setSaving(false);
    }
  };

  const confirmRemove = async () => {
    if (!removeTarget || removing) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      const response = await fetch(
        removeTarget.scope === "all"
          ? "/api/cameras"
          : `/api/cameras/${encodeURIComponent(removeTarget.cameraId)}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        setRemoveError(await responseError(response, "Could not remove camera source."));
        return;
      }
      if (removeTarget.scope === "all") {
        setCameras([]);
      } else {
        setCameras((current) => current.filter((c) => c.camera_id !== removeTarget.cameraId));
      }
      setRemoveTarget(null);
      notifyCameraChange();
      await loadCameras();
    } catch {
      setRemoveError("Could not remove camera source.");
    } finally {
      setRemoving(false);
    }
  };

  const renderStatus = (camera: CameraSource) => {
    const state = camera.enabled ? (camera.runtime_state ?? "starting") : "stopped";
    if (state === "running") {
      return (
        <Badge tone="success" dot>
          Running{camera.fps ? ` · ${Number(camera.fps).toFixed(1)} FPS` : ""}
        </Badge>
      );
    }
    if (state === "starting" || state === "reconnecting") {
      return (
        <Badge tone="warning" dot>
          {state === "starting" ? "Starting" : "Reconnecting"}
        </Badge>
      );
    }
    if (state === "error") {
      return (
        <Badge tone="danger" dot>
          Error
        </Badge>
      );
    }
    return (
      <Badge tone="neutral" dot>
        Stopped
      </Badge>
    );
  };

  void initialCameras;

  return (
    <SettingsSection
      title="Cameras & RTSP streams"
      description="All cameras are stored in PostgreSQL. Add an RTSP URL to start detection immediately, or stop/delete a running stream anytime."
    >
      {isAdmin && (
        <div className="flex flex-wrap justify-end gap-2">
          {cameras.length > 0 && (
            <Button
              variant="danger"
              icon={faTrashCan}
              onClick={() => {
                setRemoveError(null);
                setRemoveTarget({ scope: "all" });
              }}
            >
              Delete all
            </Button>
          )}
          <Button variant="primary" icon={faPlus} onClick={openNew}>
            Add camera
          </Button>
        </div>
      )}
      {loadError && (
        <p role="alert" className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger-strong">
          {loadError}
        </p>
      )}
      {removeError && !removeTarget && (
        <p role="alert" className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger-strong">
          {removeError}
        </p>
      )}
      {loading ? (
        <LoadingState label="Loading cameras…" />
      ) : cameras.length === 0 ? (
        <div className="rounded-lg border border-line">
          <EmptyState
            icon={faVideoSlash}
            title="No cameras added yet"
            description="Click Add camera above and enter an rtsp:// URL to start detecting vehicles and plates."
          />
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-b border-line bg-subtle text-xs text-muted">
                <th scope="col" className="px-4 py-3 font-medium">Camera</th>
                <th scope="col" className="px-4 py-3 font-medium">Location</th>
                <th scope="col" className="px-4 py-3 font-medium">Status</th>
                {isAdmin && <th scope="col" className="px-4 py-3 text-right font-medium">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {cameras.map((camera) => (
                <tr key={camera.camera_id}>
                  <td className="px-4 py-3">
                    <span className="block font-medium">{camera.name}</span>
                    <span className="block font-mono text-xs text-muted">{camera.camera_id}</span>
                  </td>
                  <td className="px-4 py-3 text-xs text-muted">{camera.location || "—"}</td>
                  <td className="px-4 py-3">
                    {renderStatus(camera)}
                    {!camera.rtsp_configured && (
                      <span className="ml-2 text-xs text-warning-strong">Missing RTSP URL</span>
                    )}
                    {camera.last_error && (
                      <p className="mt-1 max-w-64 truncate text-xs text-danger-strong" title={camera.last_error}>
                        {camera.last_error}
                      </p>
                    )}
                  </td>
                  {isAdmin && (
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex flex-wrap justify-end gap-2">
                        <Button
                          size="sm"
                          variant={camera.enabled ? "secondary" : "primary"}
                          icon={camera.enabled ? faStop : faPlay}
                          disabled={togglingId === camera.camera_id}
                          onClick={() => void toggleEnabled(camera)}
                        >
                          {camera.enabled ? "Stop" : "Start"}
                        </Button>
                        <Button size="sm" variant="secondary" icon={faPen} onClick={() => openEdit(camera)}>
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          icon={faTrashCan}
                          aria-label={`Delete ${camera.name}`}
                          onClick={() => {
                            setRemoveError(null);
                            setRemoveTarget({ scope: "one", cameraId: camera.camera_id, name: camera.name });
                          }}
                        >
                          Delete
                        </Button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => {
          setEditing(null);
          setDraft(EMPTY_DRAFT);
          setModalOpen(false);
        }}
        title={editing ? `Edit ${editing.camera_id}` : "Add RTSP camera"}
        footer={
          <>
            <Button
              onClick={() => {
                setEditing(null);
                setDraft(EMPTY_DRAFT);
                setModalOpen(false);
              }}
            >
              Cancel
            </Button>
            <Button variant="primary" type="submit" form="camera-source-form" disabled={saving}>
              {saving ? "Saving…" : editing ? "Save changes" : "Save & start"}
            </Button>
          </>
        }
      >
        <form id="camera-source-form" onSubmit={submit} className="space-y-4">
          {!editing && (
            <Input
              label="Camera ID"
              placeholder="CAMERA-001"
              value={draft.camera_id}
              onChange={(event) => setDraft({ ...draft, camera_id: event.target.value })}
              required
            />
          )}
          <Input
            label="Camera name"
            placeholder="Main Gate Entry"
            value={draft.name}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            required
          />
          <Input
            label="Location (optional)"
            placeholder="Gate 1, Shahrah-e-Faisal"
            value={draft.location}
            onChange={(event) => setDraft({ ...draft, location: event.target.value })}
          />
          <Input
            label="RTSP Stream URL"
            placeholder={editing?.rtsp_configured ? "Leave blank to keep existing URL" : "rtsp://127.0.0.1:8554/cctv"}
            value={draft.rtsp_url}
            onChange={(event) => setDraft({ ...draft, rtsp_url: event.target.value })}
            required={!editing || !editing.rtsp_configured}
            autoComplete="new-password"
          />
          <Toggle
            label="Run stream immediately"
            description="Pipeline 1 automatically connects to this RTSP URL and publishes live frames."
            checked={draft.enabled}
            onChange={(enabled) => setDraft({ ...draft, enabled })}
          />
          {formError && <p role="alert" className="text-sm text-danger-strong">{formError}</p>}
        </form>
      </Modal>

      <Modal
        open={removeTarget !== null}
        onClose={() => {
          if (!removing) {
            setRemoveTarget(null);
            setRemoveError(null);
          }
        }}
        title={removeTarget?.scope === "all" ? "Delete all cameras?" : "Delete camera?"}
        footer={
          <>
            <Button
              onClick={() => {
                setRemoveTarget(null);
                setRemoveError(null);
              }}
              disabled={removing}
            >
              Cancel
            </Button>
            <Button variant="danger" icon={faTrashCan} onClick={() => void confirmRemove()} disabled={removing}>
              {removing ? "Deleting…" : removeTarget?.scope === "all" ? "Delete all" : "Delete"}
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">
          {removeTarget?.scope === "all"
            ? "Stop all active camera streams and remove them from the active list?"
            : <>Stop and delete <strong className="text-fg">{removeTarget?.name}</strong> ({removeTarget?.scope === "one" ? removeTarget.cameraId : ""})?</>}
          {" "}Recorded detections in PostgreSQL are preserved.
        </p>
        {removeError && <p role="alert" className="mt-3 text-sm text-danger-strong">{removeError}</p>}
      </Modal>
    </SettingsSection>
  );
}
