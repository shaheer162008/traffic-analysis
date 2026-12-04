"use client";

import { useMemo, useState } from "react";
import {
  faBell,
  faDatabase,
  faUser,
  faVideo,
} from "@fortawesome/free-solid-svg-icons";
import type { Camera, User } from "@/types";
import { Card } from "@/components/ui/Card";
import { Tabs, type TabItem } from "@/components/ui/Tabs";
import { CameraSourceSettings } from "./CameraSourceSettings";
import { DangerZoneSettings } from "./DangerZoneSettings";
import { NotificationSettings } from "./NotificationSettings";
import { ProfileSettings } from "./ProfileSettings";
import { UsersSettings } from "./UsersSettings";
import { WatchlistSettings } from "./WatchlistSettings";

export function SettingsView({ cameras, user }: { cameras: Camera[]; user: User }) {
  const isAdmin = user.role === "admin";
  const tabs = useMemo<TabItem[]>(
    () =>
      isAdmin
        ? [
            { id: "cameras", label: "Cameras", icon: faVideo },
            { id: "alerts", label: "Alerts & Watchlist", icon: faBell },
            { id: "account", label: "Account & Users", icon: faUser },
            { id: "database", label: "Database", icon: faDatabase },
          ]
        : [
            { id: "cameras", label: "Cameras", icon: faVideo },
            { id: "alerts", label: "Alerts", icon: faBell },
            { id: "account", label: "Account", icon: faUser },
          ],
    [isAdmin],
  );
  const [tab, setTab] = useState("cameras");

  return (
    <Card>
      <Tabs items={tabs} value={tab} onChange={setTab} label="Settings sections" />
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="p-5 md:p-8">
        {tab === "cameras" && <CameraSourceSettings initialCameras={cameras} isAdmin={isAdmin} />}
        {tab === "alerts" && (
          <div className="space-y-8">
            <NotificationSettings isAdmin={isAdmin} />
            {isAdmin && <WatchlistSettings />}
          </div>
        )}
        {tab === "account" && (
          <div className="space-y-8">
            <ProfileSettings user={user} />
            {isAdmin && <UsersSettings currentUserId={user.id} />}
          </div>
        )}
        {tab === "database" && isAdmin && <DangerZoneSettings />}
      </div>
    </Card>
  );
}
