import type { PersistedSimulatorState } from '../../domain/types';

/** Persistence boundary for the simulator. Tests inject the in-memory variant. */
export interface SimulatorStore {
  loadState(): Promise<PersistedSimulatorState | null>;
  saveState(state: PersistedSimulatorState): Promise<void>;
  putBlob(id: string, blob: Blob): Promise<void>;
  getBlobs(): Promise<Map<string, Blob>>;
  deleteBlob(id: string): Promise<void>;
  clear(): Promise<void>;
}

export class MemorySimulatorStore implements SimulatorStore {
  private state: PersistedSimulatorState | null = null;
  private readonly blobs = new Map<string, Blob>();

  async loadState(): Promise<PersistedSimulatorState | null> {
    return this.state ? structuredClone(this.state) : null;
  }

  async saveState(state: PersistedSimulatorState): Promise<void> {
    this.state = structuredClone(state);
  }

  async putBlob(id: string, blob: Blob): Promise<void> {
    this.blobs.set(id, blob);
  }

  async getBlobs(): Promise<Map<string, Blob>> {
    return new Map(this.blobs);
  }

  async deleteBlob(id: string): Promise<void> {
    this.blobs.delete(id);
  }

  async clear(): Promise<void> {
    this.state = null;
    this.blobs.clear();
  }
}

const DB_NAME = 'vluu-studio';
const DB_VERSION = 1;
const STORE_KV = 'kv';
const STORE_BLOBS = 'blobs';
const STATE_KEY = 'state';

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction was aborted.'));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this browser.'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_KV)) db.createObjectStore(STORE_KV);
      if (!db.objectStoreNames.contains(STORE_BLOBS)) db.createObjectStore(STORE_BLOBS);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open IndexedDB.'));
    request.onblocked = () => reject(new Error('IndexedDB is blocked by another Studio tab.'));
  });
}

/**
 * Browser persistence: metadata/settings in one `kv` record, media blobs in a
 * separate `blobs` store so settings updates do not rewrite media bytes.
 */
export class IndexedDbSimulatorStore implements SimulatorStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private db(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = openDatabase().then((db) => {
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        return db;
      });
    }
    return this.dbPromise;
  }

  async loadState(): Promise<PersistedSimulatorState | null> {
    const db = await this.db();
    const tx = db.transaction(STORE_KV, 'readonly');
    const result = await requestToPromise(tx.objectStore(STORE_KV).get(STATE_KEY));
    return (result as PersistedSimulatorState | undefined) ?? null;
  }

  async saveState(state: PersistedSimulatorState): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(STORE_KV, 'readwrite');
    tx.objectStore(STORE_KV).put(state, STATE_KEY);
    await transactionDone(tx);
  }

  async putBlob(id: string, blob: Blob): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(STORE_BLOBS, 'readwrite');
    tx.objectStore(STORE_BLOBS).put(blob, id);
    await transactionDone(tx);
  }

  async getBlobs(): Promise<Map<string, Blob>> {
    const db = await this.db();
    const tx = db.transaction(STORE_BLOBS, 'readonly');
    const store = tx.objectStore(STORE_BLOBS);
    const [keys, values] = await Promise.all([
      requestToPromise(store.getAllKeys()),
      requestToPromise(store.getAll()),
    ]);
    const result = new Map<string, Blob>();
    keys.forEach((key, index) => {
      const value = values[index];
      if (typeof key === 'string' && value instanceof Blob) {
        result.set(key, value);
      }
    });
    return result;
  }

  async deleteBlob(id: string): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(STORE_BLOBS, 'readwrite');
    tx.objectStore(STORE_BLOBS).delete(id);
    await transactionDone(tx);
  }

  async clear(): Promise<void> {
    const db = await this.db();
    const tx = db.transaction([STORE_KV, STORE_BLOBS], 'readwrite');
    tx.objectStore(STORE_KV).clear();
    tx.objectStore(STORE_BLOBS).clear();
    await transactionDone(tx);
  }
}

export function createDefaultSimulatorStore(): SimulatorStore {
  if (typeof indexedDB === 'undefined') {
    return new MemorySimulatorStore();
  }
  return new IndexedDbSimulatorStore();
}
