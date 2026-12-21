"use client";

import { useEffect } from "react";

export function PwaRegistration() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;

    let active = true;

    navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then(async () => {
        if (!active) return;
        if (
          "storage" in navigator &&
          typeof navigator.storage?.persist === "function"
        ) {
          try {
            await navigator.storage.persist();
          } catch {
            // Persistent storage is best-effort; the app remains usable without it.
          }
        }
      })
      .catch(() => {
        // Service-worker registration must never prevent the school app from loading.
      });

    return () => {
      active = false;
    };
  }, []);

  return null;
}
