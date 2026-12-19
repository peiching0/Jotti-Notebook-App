/**
 * Local outbox: unsaved page content kept on this device.
 *
 * Requirements 9.2, 9.4, 9.5: when a save does not complete, the student's
 * unsaved content is retained locally (IndexedDB) so it survives a reload, a
 * lost connection, or exhausted retries. One entry per (user, page) holds the
 * latest unsaved content, which is always the full document, so a newer entry
 * simply replaces an older one.
 *
 * Entries are scoped by user id: a shared device must never send one
 * student's retained content under another student's session.
 *
 * Storage is behind a port. `createBrowserOutbox` uses IndexedDB and falls
 * back to memory when it is unavailable (private browsing, quota, blocked);
 * the content is also still in the editor, so the outbox is a second copy.
 */

export type OutboxStatus = "pending" | "exhausted" | "conflict" | "rejected";

export interface OutboxEntry {
  userId: string;
  pageId: string;
  /** The page document (JSON). */
  content: unknown;
  /** Server version the content was based on when it was queued. */
  baseVersion: number;
  status: OutboxStatus;
  queuedAt: string;
  retriesUsed: number;
}

export interface OutboxStorage {
  get(key: string): Promise<OutboxEntry | undefined>;
  put(key: string, entry: OutboxEntry): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface Outbox {
  get(userId: string, pageId: string): Promise<OutboxEntry | undefined>;
  put(entry: OutboxEntry): Promise<void>;
  remove(userId: string, pageId: string): Promise<void>;
}

const keyOf = (userId: string, pageId: string) => `${userId}:${pageId}`;

export function createOutbox(storage: OutboxStorage): Outbox {
  return {
    get: (userId, pageId) => storage.get(keyOf(userId, pageId)),
    put: (entry) => storage.put(keyOf(entry.userId, entry.pageId), entry),
    remove: (userId, pageId) => storage.remove(keyOf(userId, pageId)),
  };
}

export function createMemoryStorage(): OutboxStorage {
  const entries = new Map<string, OutboxEntry>();
  return {
    async get(key) {
      const entry = entries.get(key);
      return entry ? structuredClone(entry) : undefined;
    },
    async put(key, entry) {
      entries.set(key, structuredClone(entry));
    },
    async remove(key) {
      entries.delete(key);
    },
  };
}

const STORE_NAME = "entries";

function openDatabase(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
    request.onblocked = () => reject(new Error("IndexedDB open blocked"));
  });
}

/** IndexedDB-backed storage. Rejects if IndexedDB is not available. */
export function createIndexedDbStorage(databaseName = "jotti-outbox"): OutboxStorage {
  let opened: Promise<IDBDatabase> | null = null;
  const database = () => (opened ??= openDatabase(databaseName));

  async function run<T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore) => IDBRequest<T>
  ): Promise<T> {
    const db = await database();
    return new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, mode);
      const request = action(transaction.objectStore(STORE_NAME));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB failed"));
      transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB aborted"));
    });
  }

  return {
    get: (key) => run("readonly", (store) => store.get(key)) as Promise<OutboxEntry | undefined>,
    async put(key, entry) {
      await run("readwrite", (store) => store.put(entry, key));
    },
    async remove(key) {
      await run("readwrite", (store) => store.delete(key));
    },
  };
}

/** Use `primary`, but answer from `fallback` whenever `primary` fails. */
export function withFallback(primary: OutboxStorage, fallback: OutboxStorage): OutboxStorage {
  return {
    async get(key) {
      try {
        const found = await primary.get(key);
        if (found) return found;
      } catch {
        // fall through to the in-memory copy
      }
      return fallback.get(key);
    },
    async put(key, entry) {
      // Always keep the memory copy; it is what survives if IndexedDB fails.
      await fallback.put(key, entry);
      try {
        await primary.put(key, entry);
      } catch {
        // best effort
      }
    },
    async remove(key) {
      await fallback.remove(key);
      try {
        await primary.remove(key);
      } catch {
        // best effort
      }
    },
  };
}

/** Outbox for the browser: IndexedDB when available, memory otherwise. */
export function createBrowserOutbox(): Outbox {
  const memory = createMemoryStorage();
  if (typeof indexedDB === "undefined") return createOutbox(memory);
  return createOutbox(withFallback(createIndexedDbStorage(), memory));
}
