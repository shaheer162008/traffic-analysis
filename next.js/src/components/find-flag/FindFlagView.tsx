"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useMemo, useState, type FormEvent } from "react";
import {
  faBell,
  faCarSide,
  faFlag,
  faPause,
  faPlay,
  faPlus,
  faTrashCan,
} from "@fortawesome/free-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import type {
  Camera,
  Detection,
  DetectionFilters,
  FlaggedVehicle,
  Page,
  Vehicle,
  VehicleType,
} from "@/types";
import { PlateTag } from "@/components/detections/PlateTag";
import { VehicleThumbnail } from "@/components/detections/VehicleThumbnail";
import { AiSearchBar } from "@/components/ui/AiSearchBar";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ChartCard } from "@/components/ui/ChartCard";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Pagination } from "@/components/ui/Pagination";
import { Badge, StatusBadge } from "@/components/ui/StatusBadge";
import { useLiveDetectionSubscription } from "@/hooks/useLiveEvents";
import { VEHICLE_TYPES, VEHICLE_TYPE_LABELS } from "@/lib/constants";
import { filtersToParams } from "@/lib/detection-query";
import { formatFlagCriteria, matchesFlaggedVehicle } from "@/lib/flag-matcher";
import { formatDateTime, vehicleDescription } from "@/lib/utils";
import { DetectionTimeline } from "./DetectionTimeline";
import { VehicleCard } from "./VehicleCard";

const COLORS = [
  "white",
  "black",
  "silver",
  "grey",
  "red",
  "blue",
  "green",
  "yellow",
  "brown",
  "beige",
  "gold",
  "orange",
];

function buildParams(filters: DetectionFilters, extra: Record<string, string | undefined> = {}): URLSearchParams {
  const params = filtersToParams(filters);
  for (const [key, value] of Object.entries(extra)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  return params;
}

interface FlagDraft {
  title: string;
  plate: string;
  vehicleType: VehicleType | "";
  color: string;
  make: string;
  model: string;
  severity: "high" | "medium" | "low";
  note: string;
}

const EMPTY_FLAG: FlagDraft = {
  title: "",
  plate: "",
  vehicleType: "",
  color: "",
  make: "",
  model: "",
  severity: "high",
  note: "",
};

interface LiveFlagMatch {
  key: string;
  flag: FlaggedVehicle;
  detection: Detection;
  matchedAt: string;
}

interface FindFlagViewProps {
  filters: DetectionFilters;
  vehicles: Page<Vehicle>;
  selected: Vehicle | null;
  sightings: Page<Detection> | null;
  cameraBreakdown: Array<{ cameraId: string; count: number }>;
  cameras: Camera[];
  sightingsPage: number;
  initialFlags?: FlaggedVehicle[];
  isAdmin?: boolean;
}

export function FindFlagView({
  filters,
  vehicles,
  selected,
  sightings,
  cameraBreakdown,
  cameras,
  sightingsPage,
  initialFlags = [],
  isAdmin = false,
}: FindFlagViewProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [flags, setFlags] = useState<FlaggedVehicle[]>(initialFlags);
  const [liveMatches, setLiveMatches] = useState<LiveFlagMatch[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [draft, setDraft] = useState<FlagDraft>(EMPTY_FLAG);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const reloadFlags = useCallback(async () => {
    try {
      const res = await fetch("/api/flags", { cache: "no-store" });
      if (!res.ok) return;
      const body = (await res.json()) as { flags?: FlaggedVehicle[] };
      if (body.flags) setFlags(body.flags);
    } catch {
      /* ignore transient fetch error */
    }
  }, []);

  // Realtime huliya + plate matching on every live camera detection & Pipeline 2 update
  useLiveDetectionSubscription(({ detection }) => {
    const activeFlags = flags.filter((f) => f.isActive);
    for (const flag of activeFlags) {
      if (!matchesFlaggedVehicle(flag, detection)) continue;
      const key = `${flag.id}:${detection.id}`;
      setLiveMatches((current) => {
        if (current.some((m) => m.key === key)) return current;
        return [
          {
            key,
            flag,
            detection,
            matchedAt: detection.detectedAt || new Date().toISOString(),
          },
          ...current,
        ].slice(0, 20);
      });
    }
  });

  const openFlagModal = (prefill?: Partial<FlagDraft>) => {
    setDraft({ ...EMPTY_FLAG, ...prefill });
    setFormError(null);
    setModalOpen(true);
  };

  const openFlagForVehicle = (vehicle: Vehicle) => {
    const makeParts = (vehicle.make ?? "").trim().split(/\s+/).filter(Boolean);
    openFlagModal({
      title: `Wanted ${vehicle.plate || vehicle.type}`,
      plate: vehicle.plate || "",
      vehicleType: vehicle.type,
      color: (vehicle.color ?? "").toLowerCase(),
      make: makeParts[0] ?? "",
      model: makeParts.slice(1).join(" "),
      severity: "high",
    });
  };

  const submitFlag = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setFormError(null);
    try {
      const res = await fetch("/api/flags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: draft.title.trim(),
          plate: draft.plate.trim(),
          vehicleType: draft.vehicleType || null,
          color: draft.color.trim(),
          make: draft.make.trim(),
          model: draft.model.trim(),
          severity: draft.severity,
          note: draft.note.trim(),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; flag?: FlaggedVehicle };
      if (!res.ok) {
        setFormError(body.error ?? "Could not save vehicle flag.");
        return;
      }
      if (body.flag) {
        setFlags((current) => [body.flag as FlaggedVehicle, ...current]);
      } else {
        await reloadFlags();
      }
      setModalOpen(false);
      setDraft(EMPTY_FLAG);
    } finally {
      setSaving(false);
    }
  };

  const toggleFlag = async (flag: FlaggedVehicle) => {
    if (!isAdmin || busyId) return;
    setBusyId(flag.id);
    setFlags((current) => current.map((f) => (f.id === flag.id ? { ...f, isActive: !f.isActive } : f)));
    try {
      await fetch(`/api/flags/${flag.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !flag.isActive }),
      });
      await reloadFlags();
    } finally {
      setBusyId(null);
    }
  };

  const deleteFlag = async (flag: FlaggedVehicle) => {
    if (!isAdmin || busyId) return;
    setBusyId(flag.id);
    setFlags((current) => current.filter((f) => f.id !== flag.id));
    try {
      await fetch(`/api/flags/${flag.id}`, { method: "DELETE" });
      await reloadFlags();
    } finally {
      setBusyId(null);
    }
  };

  const push = useCallback(
    (params: URLSearchParams) => {
      const search = params.toString();
      if (search) {
        router.push(`${pathname}?${search}`);
      } else {
        router.push(pathname);
      }
    },
    [pathname, router],
  );

  const onAiFilterHref = useCallback(
    (href: string) => {
      const qIndex = href.indexOf("?");
      const qs = qIndex >= 0 ? href.slice(qIndex + 1) : "";
      if (qs) {
        router.push(`${pathname}?${qs}`);
      } else {
        router.push(pathname);
      }
    },
    [pathname, router],
  );

  const cameraById = useMemo(() => new Map(cameras.map((camera) => [camera.id, camera])), [cameras]);

  return (
    <div className="space-y-6">
      {/* Live Realtime Flag Matches */}
      {liveMatches.length > 0 && (
        <Card className="border-danger/50 bg-danger/5 p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-danger-strong">
              <FontAwesomeIcon icon={faBell} />
              <h2 className="text-sm font-semibold">
                Realtime Flag Alerts ({liveMatches.length})
              </h2>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setLiveMatches([])}>
              Dismiss
            </Button>
          </div>
          <ul className="space-y-2">
            {liveMatches.map((match) => (
              <li
                key={match.key}
                className="flex flex-wrap items-center gap-3 rounded-md border border-danger/30 bg-surface p-3"
              >
                <VehicleThumbnail
                  type={match.detection.vehicleType}
                  eventId={match.detection.id}
                  hasImage={match.detection.hasVehicleImage}
                  size={160}
                  priority
                  className="h-12 w-16"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="danger" dot>
                      {match.flag.title}
                    </Badge>
                    {match.detection.hasPlate && match.detection.plate && (
                      <PlateTag plate={match.detection.plate} />
                    )}
                  </div>
                  <p className="mt-1 text-xs text-muted">
                    {VEHICLE_TYPE_LABELS[match.detection.vehicleType]} ·{" "}
                    {vehicleDescription(match.detection.color, match.detection.make)} ·{" "}
                    <strong className="text-fg">{match.detection.cameraName}</strong> ·{" "}
                    {formatDateTime(match.matchedAt)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {/* Wanted / Stolen Vehicle Flags Management */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <FontAwesomeIcon icon={faFlag} className="text-danger" />
              Wanted &amp; Stolen Vehicle Flags (Huliya Alerts)
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              Mark any stolen or wanted vehicle by plate number and/or huliya (vehicle type, color, make, model). Realtime alerts fire automatically when matched on any live camera.
            </p>
          </div>
          {isAdmin && (
            <Button variant="danger" icon={faPlus} onClick={() => openFlagModal()}>
              Flag wanted vehicle
            </Button>
          )}
        </div>

        {flags.length === 0 ? (
          <div className="px-5 py-8 text-center">
            <p className="text-sm font-medium">No active vehicle flags</p>
            <p className="mt-1 text-xs text-muted">
              Click &ldquo;Flag wanted vehicle&rdquo; to track a stolen or suspect car by plate or huliya (e.g. White Toyota Corolla).
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-subtle text-xs text-muted">
                  <th scope="col" className="px-4 py-2.5 font-medium">Case / Label</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Plate / Huliya Match Rules</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Status</th>
                  {isAdmin && <th scope="col" className="px-4 py-2.5 text-right font-medium">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {flags.map((flag) => (
                  <tr key={flag.id}>
                    <td className="px-4 py-3">
                      <span className="block font-medium">{flag.title}</span>
                      {flag.note && <span className="block text-xs text-muted">{flag.note}</span>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1.5">
                        {formatFlagCriteria(flag).map((chip) => (
                          <span
                            key={chip}
                            className="inline-flex rounded border border-line bg-subtle px-2 py-0.5 text-xs font-medium"
                          >
                            {chip}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge
                        tone={!flag.isActive ? "neutral" : flag.severity === "high" ? "danger" : "warning"}
                        dot
                      >
                        {!flag.isActive ? "Paused" : flag.severity === "high" ? "Active · High" : "Active"}
                      </Badge>
                    </td>
                    {isAdmin && (
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex gap-2">
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={flag.isActive ? faPause : faPlay}
                            disabled={busyId === flag.id}
                            onClick={() => void toggleFlag(flag)}
                          >
                            {flag.isActive ? "Pause" : "Resume"}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={faTrashCan}
                            aria-label={`Delete flag ${flag.title}`}
                            disabled={busyId === flag.id}
                            onClick={() => void deleteFlag(flag)}
                          >
                            Remove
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
      </Card>

      {/* Search & Inspect Historical Sightings */}
      <div>
        <AiSearchBar
          className="mb-4"
          title="Search & trace vehicles (Instant + AI)"
          placeholder='Plate (e.g. ABC-123), "white corolla today", or ask in English / Roman Urdu…'
          onSearchFilterHref={onAiFilterHref}
          onClear={() => router.push(pathname)}
        />

        {vehicles.total === 0 ? (
          <Card>
            <EmptyState
              icon={faCarSide}
              title="No plated vehicles found"
              description="Only detections with a readable plate are grouped below. You can still flag any wanted vehicle by huliya (color/make/model) above."
            />
          </Card>
        ) : (
          <div className="grid gap-4 lg:grid-cols-3">
            <section aria-label="Matched vehicles" className="space-y-3">
              <h2 className="text-sm font-semibold">
                {vehicles.total} vehicle{vehicles.total === 1 ? "" : "s"} found
              </h2>
              {vehicles.rows.map((vehicle, index) => (
                <VehicleCard
                  key={vehicle.plateNorm}
                  vehicle={vehicle}
                  priority={index < 8}
                  selected={vehicle.plateNorm === selected?.plateNorm}
                  onSelect={() =>
                    push(
                      buildParams(filters, {
                        sel: vehicle.plateNorm,
                        sp: undefined,
                        page: vehicles.page > 1 ? String(vehicles.page) : undefined,
                      }),
                    )
                  }
                />
              ))}
              {vehicles.total > vehicles.pageSize && (
                <Pagination
                  page={vehicles.page}
                  pageSize={vehicles.pageSize}
                  total={vehicles.total}
                  onPageChange={(page) =>
                    push(
                      buildParams(filters, {
                        page: page > 1 ? String(page) : undefined,
                        sel: undefined,
                        sp: undefined,
                      }),
                    )
                  }
                />
              )}
            </section>

            {selected && (
              <div className="space-y-4 lg:col-span-2">
                <ChartCard
                  title="Vehicle information"
                  action={
                    <div className="flex items-center gap-2">
                      <PlateTag plate={selected.plate} />
                      {isAdmin && (
                        <Button
                          size="sm"
                          variant="danger"
                          icon={faFlag}
                          onClick={() => openFlagForVehicle(selected)}
                        >
                          Flag vehicle
                        </Button>
                      )}
                    </div>
                  }
                >
                  <div className="mb-5 grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <span className="block text-xs text-muted">Latest vehicle snapshot</span>
                      <VehicleThumbnail
                        type={selected.type}
                        eventId={selected.latestEventId}
                        hasImage={selected.hasVehicleImage}
                        kind="vehicle"
                        size={640}
                        natural
                      />
                    </div>
                    <div className="space-y-1.5">
                      <span className="block text-xs text-muted">Latest plate snapshot</span>
                      <VehicleThumbnail
                        type={selected.type}
                        eventId={selected.latestEventId}
                        hasImage={selected.hasPlateImage}
                        kind="plate"
                        size={320}
                        natural
                        alt={`Plate ${selected.plate} snapshot`}
                      />
                    </div>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-sm sm:grid-cols-3">
                    {[
                      ["Type", VEHICLE_TYPE_LABELS[selected.type] ?? selected.type],
                      ["Make and model", selected.make ?? "Not analysed yet"],
                      ["Colour", selected.color ?? "Not analysed yet"],
                      ["Total sightings", String(selected.totalSightings)],
                      ["First seen", formatDateTime(selected.firstSeen)],
                      ["Last seen", formatDateTime(selected.lastSeen)],
                    ].map(([label, value]) => (
                      <div key={label}>
                        <dt className="text-xs text-muted">{label}</dt>
                        <dd className="mt-0.5 font-medium">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </ChartCard>

                <div className="grid gap-4 xl:grid-cols-2">
                  <ChartCard title="Detection timeline" description={`${sightings?.total ?? 0} matching detections`} bodyClassName="p-0">
                    <div className="p-5">
                      <DetectionTimeline detections={sightings?.rows ?? []} />
                    </div>
                    {sightings && sightings.total > sightings.pageSize && (
                      <Pagination
                        page={sightings.page}
                        pageSize={sightings.pageSize}
                        total={sightings.total}
                        onPageChange={(page) =>
                          push(
                            buildParams(filters, {
                              sel: selected.plateNorm,
                              sp: page > 1 ? String(page) : undefined,
                              page: vehicles.page > 1 ? String(vehicles.page) : undefined,
                            }),
                          )
                        }
                      />
                    )}
                    <span className="sr-only">Sightings page {sightingsPage}</span>
                  </ChartCard>
                  <ChartCard title="Cameras and locations" description="Where this vehicle was seen" bodyClassName="p-0">
                    <ul className="divide-y divide-line">
                      {cameraBreakdown.map(({ cameraId, count }) => {
                        const camera = cameraById.get(cameraId);
                        return (
                          <li key={cameraId} className="flex items-center justify-between gap-3 px-5 py-3">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium">{camera?.name ?? cameraId ?? "Unknown camera"}</p>
                              <p className="truncate text-xs text-muted">
                                {camera?.location && camera.location !== "Location unavailable" ? `${camera.location} · ` : ""}
                                {count} detection{count === 1 ? "" : "s"}
                              </p>
                            </div>
                            {camera && <StatusBadge status={camera.status} />}
                          </li>
                        );
                      })}
                    </ul>
                  </ChartCard>
                </div>
                <p className="sr-only">{vehicleDescription(selected.color, selected.make)}</p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Add Wanted / Stolen Vehicle Modal */}
      <Modal
        open={modalOpen}
        onClose={() => !saving && setModalOpen(false)}
        title="Flag stolen or wanted vehicle"
        footer={
          <>
            <Button onClick={() => setModalOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button variant="danger" type="submit" form="flag-vehicle-form" icon={faFlag} disabled={saving}>
              {saving ? "Saving…" : "Activate alert flag"}
            </Button>
          </>
        }
      >
        <form id="flag-vehicle-form" onSubmit={submitFlag} className="space-y-4">
          <Input
            label="Case title / label"
            placeholder="e.g. Stolen White Corolla - FIR #412"
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            required
          />
          <Input
            label="License plate (optional — leave blank to match by huliya only)"
            placeholder="e.g. BKL-2847 or partial 2847"
            value={draft.plate}
            onChange={(e) => setDraft({ ...draft, plate: e.target.value })}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="flag-type" className="mb-1 block text-xs font-medium text-fg">
                Vehicle type (huliya)
              </label>
              <select
                id="flag-type"
                value={draft.vehicleType}
                onChange={(e) => setDraft({ ...draft, vehicleType: e.target.value as VehicleType | "" })}
                className="h-9 w-full rounded-md border border-line bg-surface px-3 text-sm outline-none focus:border-accent"
              >
                <option value="">Any type</option>
                {VEHICLE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {VEHICLE_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="flag-color" className="mb-1 block text-xs font-medium text-fg">
                Color (huliya)
              </label>
              <select
                id="flag-color"
                value={draft.color}
                onChange={(e) => setDraft({ ...draft, color: e.target.value })}
                className="h-9 w-full rounded-md border border-line bg-surface px-3 text-sm capitalize outline-none focus:border-accent"
              >
                <option value="">Any color</option>
                {COLORS.map((c) => (
                  <option key={c} value={c} className="capitalize">
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Make (optional, cars)"
              placeholder="e.g. Toyota, Suzuki, Honda"
              value={draft.make}
              onChange={(e) => setDraft({ ...draft, make: e.target.value })}
            />
            <Input
              label="Model (optional, cars)"
              placeholder="e.g. Corolla, Civic, Alto"
              value={draft.model}
              onChange={(e) => setDraft({ ...draft, model: e.target.value })}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="flag-severity" className="mb-1 block text-xs font-medium text-fg">
                Alert priority
              </label>
              <select
                id="flag-severity"
                value={draft.severity}
                onChange={(e) => setDraft({ ...draft, severity: e.target.value as "high" | "medium" | "low" })}
                className="h-9 w-full rounded-md border border-line bg-surface px-3 text-sm outline-none focus:border-accent"
              >
                <option value="high">High (Stolen / Urgent)</option>
                <option value="medium">Medium (Suspect / Watch)</option>
                <option value="low">Low (Info)</option>
              </select>
            </div>
            <Input
              label="Case note (optional)"
              placeholder="FIR / contact details"
              value={draft.note}
              onChange={(e) => setDraft({ ...draft, note: e.target.value })}
            />
          </div>
          {formError && <p role="alert" className="text-sm text-danger-strong">{formError}</p>}
        </form>
      </Modal>
    </div>
  );
}
