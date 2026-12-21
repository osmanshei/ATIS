import {
  listOfflineOperations,
  readScopedOfflineData,
  removeOfflineOperation,
  replaceOfflineOperationPayload,
  saveScopedOfflineData,
  updateOfflineOperation,
} from "@/lib/offline/store";

export type OfflineSyncResult = {
  synced: number;
  pending: number;
  conflicts: number;
};

const activeSyncs = new Map<string, Promise<OfflineSyncResult>>();

export function syncOfflineQueue(
  userId: string,
  schoolId: string,
): Promise<OfflineSyncResult> {
  if (typeof navigator === "undefined" || !navigator.onLine) {
    return Promise.resolve({ synced: 0, pending: 0, conflicts: 0 });
  }

  const scope = schoolId + ":" + userId;
  const existing = activeSyncs.get(scope);
  if (existing) return existing;

  const task = runOfflineSync(userId, schoolId).finally(() => {
    activeSyncs.delete(scope);
  });
  activeSyncs.set(scope, task);
  return task;
}

async function runOfflineSync(
  userId: string,
  schoolId: string,
): Promise<OfflineSyncResult> {
  const result: OfflineSyncResult = { synced: 0, pending: 0, conflicts: 0 };
  const operations = await listOfflineOperations(userId, schoolId);

  for (const operation of operations) {
    if (operation.status === "conflict") {
      result.conflicts += 1;
      continue;
    }

    if (
      operation.module !== "attendance" ||
      operation.operation !== "save_daily_attendance"
    ) {
      result.pending += 1;
      continue;
    }

    let payload = operation.payload as {
      classId?: string;
      attendanceDate?: string;
      expectedUpdatedAt?: string | null;
      records?: unknown[];
      notes?: string | null;
    };

    if (payload.classId && payload.attendanceDate) {
      const cacheKey = "attendance:" + payload.classId + ":" + payload.attendanceDate;
      const cached = await readScopedOfflineData<Record<string, unknown>>(
        userId,
        schoolId,
        cacheKey,
      );

      if (cached && cached.pendingOperationId === operation.id) {
        const latestVersion =
          typeof cached.expectedUpdatedAt === "string"
            ? cached.expectedUpdatedAt
            : null;

        if ((payload.expectedUpdatedAt || null) !== latestVersion) {
          const nextPayload = { ...payload, expectedUpdatedAt: latestVersion };
          const replaced = await replaceOfflineOperationPayload(
            userId,
            schoolId,
            operation.id,
            nextPayload,
          );
          if (replaced) payload = nextPayload;
        }
      }
    }

    await updateOfflineOperation(
      userId,
      schoolId,
      operation.id,
      "syncing",
      null,
    );

    try {
      const response = await fetch("/api/offline/sync", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operationId: operation.id,
          module: operation.module,
          operation: operation.operation,
          payload,
        }),
      });
      const body = await response.json().catch(() => ({}));

      if (response.ok && body?.ok === true) {
        const updatedAt =
          typeof body.updatedAt === "string" ? body.updatedAt : "";
        if (!updatedAt || !Number.isFinite(Date.parse(updatedAt))) {
          await updateOfflineOperation(
            userId,
            schoolId,
            operation.id,
            "conflict",
            "The server saved the register but did not return its new version. Reopen the register online before making further changes.",
          );
          result.conflicts += 1;
          continue;
        }

        if (payload.classId && payload.attendanceDate) {
          const cacheKey = "attendance:" + payload.classId + ":" + payload.attendanceDate;
          const cached = await readScopedOfflineData<Record<string, unknown>>(
            userId,
            schoolId,
            cacheKey,
          );

          if (cached) {
            const nextCached = {
              ...cached,
              expectedUpdatedAt: updatedAt,
              pendingOperationId:
                cached.pendingOperationId === operation.id
                  ? undefined
                  : cached.pendingOperationId,
            };
            try {
              await saveScopedOfflineData(userId, schoolId, cacheKey, nextCached);
            } catch {
              await updateOfflineOperation(
                userId,
                schoolId,
                operation.id,
                "conflict",
                "The server saved this register, but this device could not refresh its local version. Reopen the register online before making further changes.",
              );
              result.conflicts += 1;
              continue;
            }
          }
        }

        await removeOfflineOperation(userId, schoolId, operation.id);
        result.synced += 1;
        continue;
      }

      const message =
        typeof body?.error === "string"
          ? body.error
          : "The server could not accept this offline attendance register.";

      if ([400, 409, 422].includes(response.status)) {
        await updateOfflineOperation(
          userId,
          schoolId,
          operation.id,
          "conflict",
          message,
        );
        result.conflicts += 1;
        continue;
      }

      await updateOfflineOperation(
        userId,
        schoolId,
        operation.id,
        "pending",
        response.status === 401 || response.status === 403
          ? "Sign in online to synchronise this register."
          : "Connection unavailable. This register remains saved on this device.",
      );
      result.pending += 1;
      break;
    } catch {
      await updateOfflineOperation(
        userId,
        schoolId,
        operation.id,
        "pending",
        "Connection unavailable. This register remains saved on this device.",
      );
      result.pending += 1;
      break;
    }
  }

  return result;
}
