export async function clearActiveOfflineAccess() {
  if (typeof indexedDB === "undefined") return;

  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("atis-offline");

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("keys")) {
        db.createObjectStore("keys", { keyPath: "scope" });
      }
      if (!db.objectStoreNames.contains("outbox")) {
        const outbox = db.createObjectStore("outbox", { keyPath: "id" });
        outbox.createIndex("scope", "scope", { unique: false });
        outbox.createIndex("scopeStatus", ["scope", "status"], { unique: false });
        outbox.createIndex("scopeCreatedAt", ["scope", "createdAt"], { unique: false });
      }
      if (!db.objectStoreNames.contains("cache")) {
        const cache = db.createObjectStore("cache", { keyPath: "id" });
        cache.createIndex("scope", "scope", { unique: false });
      }
      if (!db.objectStoreNames.contains("meta")) {
        db.createObjectStore("meta", { keyPath: "key" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open local ATIS storage."));
  });

  try {
    if (!database.objectStoreNames.contains("meta")) return;

    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("meta", "readwrite");
      transaction.objectStore("meta").delete("active-scope");
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("Could not clear offline access."));
      transaction.onabort = () => reject(transaction.error || new Error("Could not clear offline access."));
    });
  } finally {
    database.close();
  }
}
