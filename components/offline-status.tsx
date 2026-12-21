"use client";

import { useEffect, useState } from "react";
import { getOfflineQueueCount } from "@/lib/offline/store";

export function OfflineStatus({
  userId,
  schoolId,
}: {
  userId: string;
  schoolId: string;
}) {
  const [online, setOnline] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);

  useEffect(() => {
    let active = true;

    const updateNetwork = () => setOnline(navigator.onLine);
    const updateQueue = () => {
      getOfflineQueueCount(userId, schoolId)
        .then((count) => {
          if (active) setPendingCount(count);
        })
        .catch(() => {
          // IndexedDB may be unavailable or disabled by the browser.
        });
    };

    updateNetwork();
    updateQueue();
    window.addEventListener("online", updateNetwork);
    window.addEventListener("offline", updateNetwork);
    window.addEventListener("atis:offline-queue-updated", updateQueue);

    return () => {
      active = false;
      window.removeEventListener("online", updateNetwork);
      window.removeEventListener("offline", updateNetwork);
      window.removeEventListener("atis:offline-queue-updated", updateQueue);
    };
  }, [userId, schoolId]);

  return (
    <div
      className={online ? "connection-status is-online" : "connection-status is-offline"}
      role="status"
      aria-live="polite"
      title={pendingCount ? "Unsynchronised entries are stored on this browser profile." : "Network connection status"}
    >
      <span className="connection-status-dot" aria-hidden="true" />
      <span>{online ? "Online" : "Offline"}</span>
      {pendingCount > 0 ? (
        <span className="connection-status-pending">{pendingCount} pending</span>
      ) : null}
    </div>
  );
}
