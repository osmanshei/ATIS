/**
 * ATIS offline mutation queue.
 *
 * Browser-side IndexedDB storage for work that must survive refreshes and
 * temporary network loss. This module deliberately does not cache private
 * server responses or bypass Supabase authentication/RLS.
 */

export type OfflineMutationKind = "attendance" | "ca" | "feeding";

export type OfflineMutation = {
  id: string;
  kind: OfflineMutationKind;
  userId: string;
  schoolId: string;
  createdAt: string;
  updatedAt: string;
  payload: Record<string, unknown>;
  status: "pending" | "syncing" | "failed";
  attempts: number;
  lastError?: string;
};

const DATABASE_NAME = "atis-offline";
const DATABASE_VERSION = 1;
const STORE_NAME = "mutations";

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("Offline storage is not available in this browser."));
  }

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("userId", "userId", { unique: false });
        store.createIndex("schoolId", "schoolId", { unique: false });
        store.createIndex("status", "status", { unique: false });
        store.createIndex("createdAt", "createdAt", { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open offline storage."));
    request.onblocked = () => reject(new Error("Offline storage upgrade is blocked by another ATIS tab."));
  });
}

function makeId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `atis-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export async function enqueueOfflineMutation(
  input: Omit<OfflineMutation, "id" | "createdAt" | "updatedAt" | "status" | "attempts">,
): Promise<OfflineMutation> {
  const now = new Date().toISOString();
  const mutation: OfflineMutation = {
    ...input,
    id: makeId(),
    createdAt: now,
    updatedAt: now,
    status: "pending",
    attempts: 0,
  };

  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).add(mutation);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Could not save offline work."));
    tx.onabort = () => reject(tx.error ?? new Error("Offline save was interrupted."));
  });
  db.close();
  return mutation;
}

export async function listOfflineMutations(
  userId: string,
  schoolId: string,
): Promise<OfflineMutation[]> {
  const db = await openDatabase();
  const rows = await new Promise<OfflineMutation[]>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const request = tx.objectStore(STORE_NAME).getAll();
    request.onsuccess = () => resolve(
      (request.result as OfflineMutation[])
        .filter((row) => row.userId === userId && row.schoolId === schoolId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    );
    request.onerror = () => reject(request.error ?? new Error("Could not read offline work."));
  });
  db.close();
  return rows;
}

export async function updateOfflineMutation(
  id: string,
  userId: string,
  schoolId: string,
  changes: Partial<Pick<OfflineMutation, "status" | "attempts" | "lastError">>,
): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(id);
    request.onsuccess = () => {
      const row = request.result as OfflineMutation | undefined;
      if (!row || row.userId !== userId || row.schoolId !== schoolId) {
        reject(new Error("Offline item not found for this signed-in account."));
        tx.abort();
        return;
      }
      store.put({ ...row, ...changes, updatedAt: new Date().toISOString() });
    };
    request.onerror = () => reject(request.error ?? new Error("Could not update offline work."));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Could not update offline work."));
    tx.onabort = () => reject(tx.error ?? new Error("Offline update was interrupted."));
  });
  db.close();
}

export async function removeOfflineMutation(
  id: string,
  userId: string,
  schoolId: string,
): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(id);
    request.onsuccess = () => {
      const row = request.result as OfflineMutation | undefined;
      if (row && row.userId === userId && row.schoolId === schoolId) store.delete(id);
    };
    request.onerror = () => reject(request.error ?? new Error("Could not remove synced offline work."));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Could not remove synced offline work."));
  });
  db.close();
}

export async function countOfflineMutations(
  userId: string,
  schoolId: string,
): Promise<number> {
  const rows = await listOfflineMutations(userId, schoolId);
  return rows.filter((row) => row.status !== "syncing").length;
}
