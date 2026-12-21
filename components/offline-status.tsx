"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  getOfflineQueueCount,
  saveOfflineAccessLease,
} from "@/lib/offline/store";
import { syncOfflineQueue } from "@/lib/offline/sync";

export function OfflineStatus({
  userId,
  schoolId,
  fullName,
  role,
}: {
  userId: string;
  schoolId: string;
  fullName: string;
  role: string;
}) {
  const [online, setOnline] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState("");
  const syncingRef = useRef(false);

  const updateQueue = useCallback(() => {
    getOfflineQueueCount(userId, schoolId)
      .then(setPendingCount)
      .catch(() => {
        // IndexedDB may be unavailable or disabled by the browser.
      });
  }, [userId, schoolId]);

  const syncNow = useCallback(async () => {
    if (!navigator.onLine || syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    setSyncMessage("");
    try {
      const result = await syncOfflineQueue(userId, schoolId);
      updateQueue();
      if (result.conflicts > 0) {
        setSyncMessage(result.conflicts + " item(s) need review.");
      } else if (result.synced > 0) {
        setSyncMessage(result.synced + " item(s) synchronised.");
      }
    } catch {
      setSyncMessage("Some entries are still waiting to synchronise.");
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [userId, schoolId, updateQueue]);

  useEffect(() => {
    const updateNetwork = () => setOnline(navigator.onLine);

    updateNetwork();
    updateQueue();

    if (navigator.onLine) {
      saveOfflineAccessLease(userId, schoolId, fullName, role).catch(() => {
        // Offline access is unavailable if this browser cannot store local data.
      });
      void syncNow();
    }

    const handleOnline = () => {
      updateNetwork();
      void syncNow();
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", updateNetwork);
    window.addEventListener("atis:offline-queue-updated", updateQueue);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", updateNetwork);
      window.removeEventListener("atis:offline-queue-updated", updateQueue);
    };
  }, [userId, schoolId, fullName, role, updateQueue, syncNow]);

  return (
    <div className={online ? "connection-status is-online" : "connection-status is-offline"} role="status" aria-live="polite">
      <span className="connection-status-dot" aria-hidden="true" />
      <span>{online ? "Online" : "Offline"}</span>
      {pendingCount > 0 ? (
        <span className="connection-status-pending">{pendingCount} pending</span>
      ) : null}
      {online && pendingCount > 0 ? (
        <button className="connection-sync-button" type="button" onClick={() => void syncNow()} disabled={syncing}>
          {syncing ? "Syncing…" : "Sync now"}
        </button>
      ) : null}
      {syncMessage ? <span className="connection-sync-message">{syncMessage}</span> : null}
    </div>
  );
}
