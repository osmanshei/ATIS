export type OfflineModule = "attendance" | "feeding" | "ca";
export type OfflineQueueStatus = "pending" | "syncing" | "failed" | "conflict";

type EncryptedValue = {
  iv: string;
  ciphertext: string;
};

type KeyRow = {
  scope: string;
  key: CryptoKey;
};

type QueueRow = {
  id: string;
  scope: string;
  module: OfflineModule;
  operation: string;
  payload: EncryptedValue;
  createdAt: string;
  status: OfflineQueueStatus;
  attempts: number;
  lastError: string | null;
};

type CacheRow = {
  id: string;
  scope: string;
  cacheKey: string;
  payload: EncryptedValue;
  updatedAt: string;
};

type MetaRow = {
  key: string;
  value: string;
};

export type OfflineOperation<T = unknown> = {
  id: string;
  module: OfflineModule;
  operation: string;
  payload: T;
  createdAt: string;
  status: OfflineQueueStatus;
  attempts: number;
  lastError: string | null;
};

export type OfflineAccessLease = {
  userId: string;
  schoolId: string;
  fullName: string;
  role: string;
  deviceId: string;
  issuedAt: number;
  expiresAt: number;
  modules: OfflineModule[];
};

const DATABASE_NAME = "atis-offline";
const DATABASE_VERSION = 1;
const QUEUE_UPDATED_EVENT = "atis:offline-queue-updated";
const OFFLINE_LEASE_DURATION_MS = 8 * 60 * 60 * 1000;

let databasePromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("This browser does not support offline storage."));
  }
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;

      if (!database.objectStoreNames.contains("keys")) {
        database.createObjectStore("keys", { keyPath: "scope" });
      }

      if (!database.objectStoreNames.contains("outbox")) {
        const outbox = database.createObjectStore("outbox", { keyPath: "id" });
        outbox.createIndex("scope", "scope", { unique: false });
        outbox.createIndex("scopeStatus", ["scope", "status"], { unique: false });
        outbox.createIndex("scopeCreatedAt", ["scope", "createdAt"], { unique: false });
      }

      if (!database.objectStoreNames.contains("cache")) {
        const cache = database.createObjectStore("cache", { keyPath: "id" });
        cache.createIndex("scope", "scope", { unique: false });
      }

      if (!database.objectStoreNames.contains("meta")) {
        database.createObjectStore("meta", { keyPath: "key" });
      }
    };

    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        databasePromise = null;
      };
      resolve(database);
    };

    request.onerror = () => {
      databasePromise = null;
      reject(request.error || new Error("Offline storage could not be opened."));
    };

    request.onblocked = () => {
      databasePromise = null;
      reject(new Error("Offline storage is busy in another ATIS tab. Close older tabs and try again."));
    };
  });

  return databasePromise;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Offline storage request failed."));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("Offline storage transaction failed."));
    transaction.onabort = () => reject(transaction.error || new Error("Offline storage transaction was cancelled."));
  });
}

function makeScope(userId: string, schoolId: string) {
  const user = String(userId || "").trim();
  const school = String(schoolId || "").trim();
  if (!user || !school) throw new Error("A signed-in school user is required for offline storage.");
  return school + ":" + user;
}

function encodeBase64(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function decodeBase64(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function readEncryptionKey(scope: string): Promise<CryptoKey | null> {
  const database = await openDatabase();
  const transaction = database.transaction("keys", "readonly");
  const done = transactionDone(transaction);
  const row = await requestResult(
    transaction.objectStore("keys").get(scope) as IDBRequest<KeyRow | undefined>,
  );
  await done;
  return row?.key || null;
}

async function getOrCreateEncryptionKey(scope: string): Promise<CryptoKey> {
  const existing = await readEncryptionKey(scope);
  if (existing) return existing;

  if (!globalThis.crypto?.subtle) {
    throw new Error("Secure offline storage is unavailable in this browser.");
  }

  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );

  const database = await openDatabase();
  const transaction = database.transaction("keys", "readwrite");
  const done = transactionDone(transaction);

  try {
    await requestResult(
      transaction.objectStore("keys").add({ scope, key } satisfies KeyRow),
    );
    await done;
    return key;
  } catch (error) {
    await done.catch(() => undefined);
    const racedKey = await readEncryptionKey(scope);
    if (racedKey) return racedKey;
    throw error;
  }
}

async function encryptValue(scope: string, value: unknown): Promise<EncryptedValue> {
  const key = await getOrCreateEncryptionKey(scope);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plainText = new TextEncoder().encode(JSON.stringify(value));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    plainText,
  );

  return {
    iv: encodeBase64(iv),
    ciphertext: encodeBase64(new Uint8Array(encrypted)),
  };
}

async function decryptValue<T>(scope: string, value: EncryptedValue): Promise<T> {
  const key = await readEncryptionKey(scope);
  if (!key) throw new Error("The local encryption key for this account is unavailable.");

  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: decodeBase64(value.iv) },
    key,
    decodeBase64(value.ciphertext),
  );

  return JSON.parse(new TextDecoder().decode(decrypted)) as T;
}

function notifyQueueUpdated() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(QUEUE_UPDATED_EVENT));
  }
}

async function readMeta(key: string): Promise<string | null> {
  const database = await openDatabase();
  const transaction = database.transaction("meta", "readonly");
  const done = transactionDone(transaction);
  const row = await requestResult(
    transaction.objectStore("meta").get(key) as IDBRequest<MetaRow | undefined>,
  );
  await done;
  return row?.value || null;
}

async function writeMeta(key: string, value: string) {
  const database = await openDatabase();
  const transaction = database.transaction("meta", "readwrite");
  const done = transactionDone(transaction);
  await requestResult(transaction.objectStore("meta").put({ key, value } satisfies MetaRow));
  await done;
}

export async function getOfflineQueueCount(userId: string, schoolId: string) {
  const scope = makeScope(userId, schoolId);
  const database = await openDatabase();
  const transaction = database.transaction("outbox", "readonly");
  const done = transactionDone(transaction);
  const count = await requestResult(
    transaction.objectStore("outbox").index("scope").count(IDBKeyRange.only(scope)),
  );
  await done;
  return count;
}

export async function listOfflineOperations<T = unknown>(
  userId: string,
  schoolId: string,
): Promise<OfflineOperation<T>[]> {
  const scope = makeScope(userId, schoolId);
  const database = await openDatabase();
  const transaction = database.transaction("outbox", "readonly");
  const done = transactionDone(transaction);
  const rows = await requestResult(
    transaction.objectStore("outbox").index("scope").getAll(IDBKeyRange.only(scope)) as IDBRequest<QueueRow[]>,
  );
  await done;

  const ordered = rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return Promise.all(
    ordered.map(async (row) => ({
      id: row.id,
      module: row.module,
      operation: row.operation,
      payload: await decryptValue<T>(scope, row.payload),
      createdAt: row.createdAt,
      status: row.status,
      attempts: row.attempts,
      lastError: row.lastError,
    })),
  );
}

export async function enqueueOfflineOperation<T>(
  userId: string,
  schoolId: string,
  module: OfflineModule,
  operation: string,
  payload: T,
) {
  const scope = makeScope(userId, schoolId);
  const row: QueueRow = {
    id: crypto.randomUUID(),
    scope,
    module,
    operation,
    payload: await encryptValue(scope, payload),
    createdAt: new Date().toISOString(),
    status: "pending",
    attempts: 0,
    lastError: null,
  };

  const database = await openDatabase();
  const transaction = database.transaction("outbox", "readwrite");
  const done = transactionDone(transaction);
  await requestResult(transaction.objectStore("outbox").add(row));
  await done;
  notifyQueueUpdated();
  return row.id;
}

export async function replaceOfflineOperationPayload<T>(
  userId: string,
  schoolId: string,
  operationId: string,
  payload: T,
) {
  const scope = makeScope(userId, schoolId);
  const encrypted = await encryptValue(scope, payload);
  const database = await openDatabase();
  const transaction = database.transaction("outbox", "readwrite");
  const done = transactionDone(transaction);
  const store = transaction.objectStore("outbox");
  const row = await requestResult(store.get(operationId) as IDBRequest<QueueRow | undefined>);

  if (!row || row.scope !== scope || row.status === "syncing") {
    await done;
    return false;
  }

  row.payload = encrypted;
  row.status = "pending";
  row.lastError = null;
  store.put(row);
  await done;
  notifyQueueUpdated();
  return true;
}

export async function updateOfflineOperation(
  userId: string,
  schoolId: string,
  operationId: string,
  status: OfflineQueueStatus,
  lastError: string | null = null,
) {
  const scope = makeScope(userId, schoolId);
  const database = await openDatabase();
  const transaction = database.transaction("outbox", "readwrite");
  const done = transactionDone(transaction);
  const store = transaction.objectStore("outbox");
  const row = await requestResult(store.get(operationId) as IDBRequest<QueueRow | undefined>);

  if (row && row.scope === scope) {
    row.status = status;
    row.lastError = lastError;
    if (status === "failed") row.attempts += 1;
    store.put(row);
  }

  await done;
  notifyQueueUpdated();
}

export async function removeOfflineOperation(
  userId: string,
  schoolId: string,
  operationId: string,
) {
  const scope = makeScope(userId, schoolId);
  const database = await openDatabase();
  const transaction = database.transaction("outbox", "readwrite");
  const done = transactionDone(transaction);
  const store = transaction.objectStore("outbox");
  const row = await requestResult(store.get(operationId) as IDBRequest<QueueRow | undefined>);

  if (row && row.scope === scope) store.delete(operationId);

  await done;
  notifyQueueUpdated();
}

export async function saveScopedOfflineData<T>(
  userId: string,
  schoolId: string,
  cacheKey: string,
  value: T,
) {
  const scope = makeScope(userId, schoolId);
  const row: CacheRow = {
    id: scope + ":" + cacheKey,
    scope,
    cacheKey,
    payload: await encryptValue(scope, value),
    updatedAt: new Date().toISOString(),
  };

  const database = await openDatabase();
  const transaction = database.transaction("cache", "readwrite");
  const done = transactionDone(transaction);
  await requestResult(transaction.objectStore("cache").put(row));
  await done;
}

export async function readScopedOfflineData<T>(
  userId: string,
  schoolId: string,
  cacheKey: string,
): Promise<T | null> {
  const scope = makeScope(userId, schoolId);
  const database = await openDatabase();
  const transaction = database.transaction("cache", "readonly");
  const done = transactionDone(transaction);
  const row = await requestResult(
    transaction.objectStore("cache").get(scope + ":" + cacheKey) as IDBRequest<CacheRow | undefined>,
  );
  await done;
  return row ? decryptValue<T>(scope, row.payload) : null;
}

export async function getOfflineDeviceId() {
  const existing = await readMeta("device-id");
  if (existing) return existing;

  const value = crypto.randomUUID();
  const database = await openDatabase();
  const transaction = database.transaction("meta", "readwrite");
  const done = transactionDone(transaction);

  try {
    await requestResult(
      transaction.objectStore("meta").add({ key: "device-id", value } satisfies MetaRow),
    );
    await done;
    return value;
  } catch (error) {
    await done.catch(() => undefined);
    const retry = await readMeta("device-id");
    if (retry) return retry;
    throw error;
  }
}

export async function saveOfflineAccessLease(
  userId: string,
  schoolId: string,
  fullName: string,
  role: string,
) {
  if (typeof navigator !== "undefined" && navigator.storage?.persist) {
    try {
      await navigator.storage.persist();
    } catch {
      // Persistence is best-effort and varies by browser.
    }
  }

  const scope = makeScope(userId, schoolId);
  const deviceId = await getOfflineDeviceId();
  const issuedAt = Date.now();
  const modules: OfflineModule[] =
    ["admin", "supervisor", "teacher"].includes(role) ? ["attendance"] : [];

  const lease: OfflineAccessLease = {
    userId,
    schoolId,
    fullName,
    role,
    deviceId,
    issuedAt,
    expiresAt: issuedAt + OFFLINE_LEASE_DURATION_MS,
    modules,
  };

  await saveScopedOfflineData(userId, schoolId, "access-lease", lease);
  await writeMeta("active-scope", scope);
}

export async function getActiveOfflineLease(): Promise<OfflineAccessLease | null> {
  try {
    const scope = await readMeta("active-scope");
    if (!scope) return null;

    const separator = scope.indexOf(":");
    if (separator <= 0 || separator === scope.length - 1) return null;

    const schoolId = scope.slice(0, separator);
    const userId = scope.slice(separator + 1);
    const lease = await readScopedOfflineData<OfflineAccessLease>(
      userId,
      schoolId,
      "access-lease",
    );

    if (!lease || lease.expiresAt <= Date.now()) return null;
    if (lease.userId !== userId || lease.schoolId !== schoolId) return null;
    if (lease.deviceId !== await getOfflineDeviceId()) return null;
    if (!lease.modules.includes("attendance")) return null;

    return lease;
  } catch {
    return null;
  }
}
