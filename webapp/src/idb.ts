/**
 * Full file index storage in IndexedDB (no 5MB localStorage limit), so
 * search and category views can cover the entire drive. Meta + a small
 * "recent" list load instantly; the full record set loads on demand.
 */
import type { FileRec, ScanIndex } from "./types";

const DB_NAME = "wdav-files";
const DB_VER = 2;

export interface IndexMeta {
  connId: string;
  ts: number;
  dirCount: number;
  fileCount: number;
  totalSize: number;
  catStats: ScanIndex["catStats"];
  quota: ScanIndex["quota"];
  failedDirs: number;
  partial: boolean;
  recent: FileRec[];
}

/** Resumable scan frontier: pending directories + progress counters. */
export interface ScanState {
  connId: string;
  ts: number;
  queue: string[];
  dirCount: number;
  failedDirs: number;
  quota: ScanIndex["quota"];
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "connId" });
        }
        if (!db.objectStoreNames.contains("files")) {
          const store = db.createObjectStore("files", { keyPath: ["connId", "p"] });
          store.createIndex("conn", "connId", { unique: false });
        }
        if (!db.objectStoreNames.contains("scans")) {
          db.createObjectStore("scans", { keyPath: "connId" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

export async function getScanState(connId: string): Promise<ScanState | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const r = db.transaction("scans").objectStore("scans").get(connId);
    r.onsuccess = () => resolve((r.result as ScanState) ?? null);
    r.onerror = () => reject(r.error);
  });
}

export async function putScanState(state: ScanState): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction("scans", "readwrite");
    t.objectStore("scans").put(state);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export async function deleteScanState(connId: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction("scans", "readwrite");
    t.objectStore("scans").delete(connId);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export async function getMeta(connId: string): Promise<IndexMeta | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const r = db.transaction("meta").objectStore("meta").get(connId);
    r.onsuccess = () => resolve((r.result as IndexMeta) ?? null);
    r.onerror = () => reject(r.error);
  });
}

export async function putMeta(meta: IndexMeta): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction("meta", "readwrite");
    t.objectStore("meta").put(meta);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export async function getAllFiles(connId: string): Promise<FileRec[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const r = db
      .transaction("files")
      .objectStore("files")
      .index("conn")
      .getAll(connId);
    r.onsuccess = () =>
      resolve(
        (r.result as { p: string; s: number; m: number }[]).map(({ p, s, m }) => ({
          p,
          s,
          m,
        })),
      );
    r.onerror = () => reject(r.error);
  });
}

export async function replaceAllFiles(connId: string, files: FileRec[]): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction("files", "readwrite");
    const store = t.objectStore("files");
    const cursorReq = store.index("conn").openKeyCursor(IDBKeyRange.only(connId));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        store.delete(cursor.primaryKey);
        cursor.continue();
      } else {
        for (const f of files) store.put({ connId, p: f.p, s: f.s, m: f.m });
      }
    };
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export async function putFiles(connId: string, files: FileRec[]): Promise<void> {
  if (files.length === 0) return;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction("files", "readwrite");
    const store = t.objectStore("files");
    for (const f of files) store.put({ connId, p: f.p, s: f.s, m: f.m });
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export async function putFile(connId: string, f: FileRec): Promise<void> {
  return putFiles(connId, [f]);
}

export async function deleteFiles(connId: string, paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction("files", "readwrite");
    const store = t.objectStore("files");
    for (const p of paths) store.delete([connId, p]);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export async function deleteConnData(connId: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(["meta", "files", "scans"], "readwrite");
    t.objectStore("meta").delete(connId);
    t.objectStore("scans").delete(connId);
    const cursorReq = t
      .objectStore("files")
      .index("conn")
      .openCursor(IDBKeyRange.only(connId));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}
