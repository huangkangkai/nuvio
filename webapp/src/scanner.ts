import { davList, davTest } from "./api";
import { categoryOf, type Conn, type FileRec, type Quota, type ScanIndex } from "./types";

/** Snapshot file list cap for lightweight UI updates; final result is complete. */
const LIST_CAP = 20000;
const CONCURRENCY = 6;
const SNAPSHOT_INTERVAL_MS = 1500;
const CHECKPOINT_INTERVAL_MS = 20_000;

export interface ScanResume {
  queue: string[];
  dirCount: number;
  failedDirs: number;
  quota: Quota | null;
  files: FileRec[];
}

export interface ScanCheckpoint {
  queue: string[];
  dirCount: number;
  failedDirs: number;
  quota: Quota | null;
  files: FileRec[];
}

const MAX_DIR_RETRIES = 2;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /429|503|502|504|限流|频繁|超时|网络/i.test(msg);
}

async function listWithRetry(
  conn: Conn,
  path: string,
  isCancelled: () => boolean,
) {
  let attempt = 0;
  while (true) {
    try {
      return await davList(conn, path);
    } catch (e) {
      if (isCancelled() || attempt >= MAX_DIR_RETRIES || !isRetryableError(e)) {
        throw e;
      }
      attempt += 1;
      await sleep(600 * attempt * attempt);
      if (isCancelled()) throw new Error("cancelled");
    }
  }
}

/**
 * Breadth-first crawl of the ENTIRE WebDAV tree (no directory cap) using
 * Depth:1 PROPFIND per directory. Supports resuming from a persisted
 * frontier (pending queue + collected files); file records and visited
 * directories are deduped by path so overlapping checkpoints or symlink
 * loops never double-count or infinite-loop. Periodic checkpoints let an
 * interrupted scan continue where it left off.
 */
export async function scanConnection(
  conn: Conn,
  onProgress: (dirsDone: number, snapshot: ScanIndex | null) => void,
  isCancelled: () => boolean,
  onCheckpoint?: (cp: ScanCheckpoint) => void,
  resume?: ScanResume | null,
): Promise<ScanIndex> {
  const fileMap = new Map<string, FileRec>();
  const visitedDirs = new Set<string>([""]);
  const catStats: ScanIndex["catStats"] = {};
  let dirCount = 0;
  let fileCount = 0;
  let totalSize = 0;
  let failedDirs = 0;
  let quota: Quota | null = null;
  let lastEmit = 0;
  let lastCheckpoint = Date.now();

  const account = (path: string, size: number, mtime: number) => {
    const old = fileMap.get(path);
    if (old) {
      if (old.s !== size) {
        const delta = size - old.s;
        totalSize += delta;
        const st = catStats[categoryOf(path)];
        if (st) st.s = Math.max(0, st.s + delta);
        old.s = size;
      }
      old.m = mtime;
      return;
    }
    fileCount += 1;
    totalSize += size;
    const cat = categoryOf(path);
    const st = catStats[cat] ?? (catStats[cat] = { n: 0, s: 0 });
    st.n += 1;
    st.s += size;
    fileMap.set(path, { p: path, s: size, m: mtime });
  };

  const allFiles = () => [...fileMap.values()];

  const snapshot = (): ScanIndex => {
    const files = allFiles();
    return {
      ts: Date.now(),
      files: files.length <= LIST_CAP ? files : files.slice(0, LIST_CAP),
      dirCount,
      fileCount,
      totalSize,
      catStats: { ...catStats },
      truncated: false,
      failedDirs,
      quota,
    };
  };

  const emit = (force: boolean) => {
    const now = Date.now();
    if (force || now - lastEmit >= SNAPSHOT_INTERVAL_MS) {
      lastEmit = now;
      onProgress(dirCount, snapshot());
    }
  };

  const checkpoint = (force: boolean) => {
    if (!onCheckpoint) return;
    const now = Date.now();
    if (force || now - lastCheckpoint >= CHECKPOINT_INTERVAL_MS) {
      lastCheckpoint = now;
      onCheckpoint({
        queue: queue.slice(),
        dirCount,
        failedDirs,
        quota,
        files: allFiles(),
      });
    }
  };

  let queue: string[] = [];
  const enqueueDir = (dirPath: string) => {
    const norm = dirPath.replace(/^\/+/, "").replace(/\/+$/, "");
    if (!norm || visitedDirs.has(norm)) return;
    visitedDirs.add(norm);
    queue.push(norm);
  };

  if (resume && resume.queue.length > 0) {
    // Continue from the persisted frontier; aggregates rebuild from files.
    for (const f of resume.files) {
      fileMap.set(f.p, { ...f });
      fileCount += 1;
      totalSize += f.s;
      const cat = categoryOf(f.p);
      const st = catStats[cat] ?? (catStats[cat] = { n: 0, s: 0 });
      st.n += 1;
      st.s += f.s;
    }
    dirCount = resume.dirCount;
    failedDirs = resume.failedDirs;
    quota = resume.quota;
    for (const d of resume.queue) enqueueDir(d);
    // Refresh quota cheaply without re-walking the root.
    try {
      const root = await davTest(conn);
      if (root.quota) quota = root.quota;
    } catch {
      /* keep persisted quota */
    }
    emit(true);
  } else {
    const root = await listWithRetry(conn, "", isCancelled);
    quota = root.quota;
    for (const e of root.entries) {
      if (e.dir) enqueueDir(e.path);
      else account(e.path, e.size, e.mtime);
    }
    emit(true);
    checkpoint(true);
  }

  let adaptiveConcurrency = CONCURRENCY;

  while (queue.length > 0) {
    if (isCancelled()) throw new Error("cancelled");
    const batch = queue.slice(0, adaptiveConcurrency);
    queue = queue.slice(adaptiveConcurrency);
    const results = await Promise.allSettled(
      batch.map((path) => listWithRetry(conn, path, isCancelled)),
    );
    let batchErrors = 0;
    for (let i = 0; i < results.length; i += 1) {
      const r = results[i];
      if (r.status !== "fulfilled") {
        if (isCancelled()) throw new Error("cancelled");
        failedDirs += 1;
        batchErrors += 1;
        continue;
      }
      dirCount += 1;
      for (const e of r.value.entries) {
        if (e.dir) {
          enqueueDir(e.path);
        } else {
          account(e.path, e.size, e.mtime);
        }
      }
    }
    // Back off concurrency when the server starts throttling (e.g. Jianguoyun).
    if (batchErrors > 0) {
      adaptiveConcurrency = Math.max(2, adaptiveConcurrency - 2);
    } else if (adaptiveConcurrency < CONCURRENCY) {
      adaptiveConcurrency += 1;
    }
    emit(false);
    checkpoint(false);
  }

  // Complete file list, most recent first (recent/search derive from it).
  const files = allFiles().sort((a, b) => b.m - a.m);
  return {
    ts: Date.now(),
    files,
    dirCount,
    fileCount,
    totalSize,
    catStats,
    truncated: false,
    failedDirs,
    quota,
  };
}
