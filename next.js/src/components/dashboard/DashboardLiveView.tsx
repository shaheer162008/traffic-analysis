"use client";

import { useEffect, useState } from "react";
import { faBullseye, faCalendarDay, faCarSide, faVideo } from "@fortawesome/free-solid-svg-icons";
import type {
  Camera,
  Detection,
  DetectionStatistics,
  DistributionPoint,
  TimeSeriesPoint,
} from "@/types";
import { DeferredActivityChart } from "@/components/dashboard/DeferredActivityChart";
import { CameraStatusPanel } from "@/components/dashboard/CameraStatus";
import { DetectionOverview } from "@/components/dashboard/DetectionOverview";
import { RecentDetections } from "@/components/dashboard/RecentDetections";
import { StatCard, type StatChange } from "@/components/dashboard/StatCard";
import { AiSearchBar } from "@/components/ui/AiSearchBar";
import { ChartCard } from "@/components/ui/ChartCard";
import { useLiveDetectionSubscription } from "@/hooks/useLiveEvents";
import { formatNumber } from "@/lib/utils";

interface DashboardLiveViewProps {
  initialStats: DetectionStatistics;
  initialActivity: TimeSeriesPoint[];
  initialDistribution: DistributionPoint[];
  initialRecent: Detection[];
  initialCameras: Camera[];
}

function toChange(value: number | null, unit: string): StatChange | undefined {
  if (value === null) return undefined;
  return { text: `${Math.abs(value)}${unit}`, trend: value > 0 ? "up" : value < 0 ? "down" : "flat" };
}

export function DashboardLiveView({
  initialStats,
  initialActivity,
  initialDistribution,
  initialRecent,
  initialCameras,
}: DashboardLiveViewProps) {
  const [stats, setStats] = useState(initialStats);
  const [activity, setActivity] = useState(initialActivity);
  const [distribution, setDistribution] = useState(initialDistribution);
  const [recent, setRecent] = useState(initialRecent);
  const [cameras, setCameras] = useState(initialCameras);

  useLiveDetectionSubscription(({ detection, isUpdate }) => {
    if (isUpdate) {
      setRecent((current) =>
        current.map((item) => (item.id === detection.id ? detection : item)),
      );
      return;
    }

    setRecent((current) => {
      if (current.some((item) => item.id === detection.id)) return current;
      return [detection, ...current].slice(0, 6);
    });

    setStats((current) => ({
      ...current,
      totalVehicles: current.totalVehicles + 1,
      todayVehicles: current.todayVehicles + 1,
    }));

    const hourKey = (detection.detectedAt || new Date().toISOString()).slice(0, 13);
    setActivity((current) =>
      current.map((point, index) =>
        point.key === hourKey || (!point.key && index === current.length - 1)
          ? { ...point, detections: point.detections + 1 }
          : point,
      ),
    );

    setDistribution((current) =>
      current.map((item) =>
        item.name === detection.vehicleType ? { ...item, value: item.value + 1 } : item,
      ),
    );

    if (detection.cameraId) {
      setCameras((current) =>
        current.map((camera) =>
          camera.id === detection.cameraId
            ? {
                ...camera,
                status: "online",
                lastActivity: detection.detectedAt || new Date().toISOString(),
                detectionsToday: camera.detectionsToday + 1,
              }
            : camera,
        ),
      );
    }
  });

  useEffect(() => {
    let cancelled = false;
    const syncCameras = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch("/api/cameras", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const body = (await res.json()) as {
          cameras?: Array<{
            camera_id: string;
            name: string | null;
            location: string | null;
            enabled: boolean;
            runtime_state: string | null;
          }>;
        };
        const rows = body.cameras ?? [];
        setCameras((current) => {
          const prevById = new Map(current.map((c) => [c.id, c]));
          return rows.map((row) => {
            const prev = prevById.get(row.camera_id);
            const state = row.runtime_state ?? "stopped";
            const status: Camera["status"] = !row.enabled
              ? "offline"
              : state === "running"
                ? "online"
                : state === "error" || state === "reconnecting" || state === "starting"
                  ? "warning"
                  : "offline";
            return {
              id: row.camera_id,
              name: row.name || prev?.name || row.camera_id,
              location: row.location || prev?.location || "Location unavailable",
              status,
              lastActivity: prev?.lastActivity ?? "",
              detectionsToday: prev?.detectionsToday ?? 0,
            };
          });
        });
        const onlineCount = rows.filter((r) => r.enabled && r.runtime_state === "running").length;
        setStats((current) => ({
          ...current,
          activeCameras: onlineCount,
          totalCameras: rows.length,
        }));
      } catch {
        /* non-fatal poll */
      }
    };
    const onChanged = () => void syncCameras();
    window.addEventListener("cpk:cameras-changed", onChanged);
    const timer = window.setInterval(() => void syncCameras(), 4_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("cpk:cameras-changed", onChanged);
    };
  }, []);

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Total vehicles detected" value={formatNumber(stats.totalVehicles)} icon={faCarSide} note="All recorded detections" />
        <StatCard label="Vehicles detected today" value={formatNumber(stats.todayVehicles)} icon={faCalendarDay} change={toChange(stats.todayChange, "%")} comparison="vs same time yesterday" />
        <StatCard label="Active cameras" value={`${stats.activeCameras} of ${stats.totalCameras}`} icon={faVideo} note="Cameras marked active" />
        <StatCard label="Plate read confidence" value={`${stats.accuracy}%`} icon={faBullseye} change={toChange(stats.accuracyChange, " pts")} comparison="vs previous 7 days" note="Average over the last 7 days" />
      </div>

      <AiSearchBar
        className="mt-4"
        title="Search detections with AI"
        placeholder='Ask in English or Roman Urdu — e.g. "aaj kitni gariyan aayin" or "red van near gate 3 last hour"'
      />

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <ChartCard className="lg:col-span-2" title="Detection activity" description="Vehicles detected per hour, last 24 hours (UTC)">
          <DeferredActivityChart data={activity} />
        </ChartCard>
        <DetectionOverview distribution={distribution} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <div className="min-w-0 xl:col-span-2">
          <RecentDetections detections={recent} />
        </div>
        <CameraStatusPanel cameras={cameras} />
      </div>
    </>
  );
}
