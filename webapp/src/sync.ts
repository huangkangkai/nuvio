import { davList } from "./api";
import {
  nativeDavDownloadToLocal,
  nativeLocalList,
  nativeLocalOp,
  nativeLocalUploadToDav,
} from "./native";
import type { SyncRule } from "./store";
import { ensureRemoteDir, type TransferProgress } from "./transfer";
import { joinPath, parentPath, type Conn, type FileRec } from "./types";

interface FlatFile {
  rel: string;
  fullPath: string;
  name: string;
  size: number;
  mtime: number;
}

async function walkLocalFlat(baseDir: string, signal?: AbortSignal): Promise<Map<string, FlatFile>> {
  const map = new Map<string, FlatFile>();
  const walk = async (curDir: string, relPrefix: string) => {
    if (signal?.aborted) throw new Error("同步已取消");
    let entries: { name: string; path: string; dir: boolean; size: number; mtime: number }[] = [];
    try {
      entries = await nativeLocalList(curDir, false);
    } catch {
      return;
    }
    for (const e of entries) {
      const rel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
      if (e.dir) {
        await walk(e.path, rel);
      } else {
        map.set(rel, { rel, fullPath: e.path, name: e.name, size: e.size, mtime: e.mtime });
      }
    }
  };
  await walk(baseDir, "");
  return map;
}

async function walkRemoteFlat(conn: Conn, baseDir: string, signal?: AbortSignal): Promise<Map<string, FlatFile>> {
  const map = new Map<string, FlatFile>();
  const visited = new Set<string>();
  const walk = async (curDir: string, relPrefix: string) => {
    if (signal?.aborted) throw new Error("同步已取消");
    if (visited.has(curDir)) return;
    visited.add(curDir);
    let entries: { name: string; path: string; dir: boolean; size: number; mtime: number }[] = [];
    try {
      const r = await davList(conn, curDir);
      entries = r.entries;
    } catch {
      return;
    }
    for (const e of entries) {
      const rel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
      if (e.dir) {
        await walk(e.path, rel);
      } else {
        map.set(rel, { rel, fullPath: e.path, name: e.name, size: e.size, mtime: e.mtime });
      }
    }
  };
  await walk(baseDir, "");
  return map;
}

async function ensureNestedRemoteDir(conn: Conn, baseDir: string, relDir: string, created: Set<string>) {
  if (!relDir) {
    if (baseDir && !created.has(baseDir)) {
      await ensureRemoteDir(conn, baseDir);
      created.add(baseDir);
    }
    return;
  }
  const segs = relDir.split("/");
  let acc = baseDir;
  if (acc && !created.has(acc)) {
    await ensureRemoteDir(conn, acc);
    created.add(acc);
  }
  for (const s of segs) {
    acc = joinPath(acc, s);
    if (!created.has(acc)) {
      await ensureRemoteDir(conn, acc);
      created.add(acc);
    }
  }
}

/**
 * Incremental folder sync: compares local and WebDAV trees by relative path,
 * file size, and mtime (2s tolerance), transferring only new or modified files.
 */
export async function runIncrementalSync({
  rule,
  conn,
  onProgress,
  signal,
}: {
  rule: SyncRule;
  conn: Conn;
  onProgress: (p: TransferProgress) => void;
  signal?: AbortSignal;
}): Promise<{ uploaded: number; downloaded: number; skipped: number; added: FileRec[] }> {
  const label = `同步：${rule.name}`;
  onProgress({ label, name: "正在比对本机与云端文件差异…", pct: 0, idx: 0, total: 0 });
  const [localMap, remoteMap] = await Promise.all([
    walkLocalFlat(rule.localDir, signal),
    walkRemoteFlat(conn, rule.remoteDir, signal),
  ]);

  const toUpload: FlatFile[] = [];
  const toDownload: FlatFile[] = [];
  let skipped = 0;

  if (rule.direction === "local_to_cloud" || rule.direction === "both") {
    for (const [rel, lf] of localMap) {
      const rf = remoteMap.get(rel);
      if (!rf) {
        toUpload.push(lf);
      } else if (lf.size !== rf.size && (rule.direction === "local_to_cloud" || lf.mtime > rf.mtime + 2000)) {
        toUpload.push(lf);
      } else {
        skipped += 1;
      }
    }
  }

  if (rule.direction === "cloud_to_local" || rule.direction === "both") {
    for (const [rel, rf] of remoteMap) {
      const lf = localMap.get(rel);
      if (!lf) {
        toDownload.push(rf);
      } else if (rf.size !== lf.size && (rule.direction === "cloud_to_local" || rf.mtime > lf.mtime + 2000)) {
        toDownload.push(rf);
      } else if (rule.direction === "cloud_to_local") {
        skipped += 1;
      }
    }
  }

  const total = toUpload.length + toDownload.length;
  if (total === 0) {
    return { uploaded: 0, downloaded: 0, skipped, added: [] };
  }

  const createdRemoteDirs = new Set<string>();
  const added: FileRec[] = [];
  let done = 0;

  for (const lf of toUpload) {
    if (signal?.aborted) throw new Error("同步已取消");
    done += 1;
    const relParent = parentPath(lf.rel);
    await ensureNestedRemoteDir(conn, rule.remoteDir, relParent, createdRemoteDirs);
    const dstPath = joinPath(rule.remoteDir, lf.rel);
    onProgress({ label, name: lf.name, pct: 0, idx: done, total });
    await nativeLocalUploadToDav(
      lf.fullPath,
      conn,
      dstPath,
      (pct) => onProgress({ label, name: lf.name, pct, idx: done, total }),
      false,
      signal,
    );
    added.push({ p: dstPath, s: lf.size, m: Date.now() });
  }

  for (const rf of toDownload) {
    if (signal?.aborted) throw new Error("同步已取消");
    done += 1;
    const dstPath = joinPath(rule.localDir, rf.rel);
    const relParent = parentPath(dstPath);
    if (relParent) await nativeLocalOp("MKCOL", relParent).catch(() => {});
    onProgress({ label, name: rf.name, pct: 0, idx: done, total });
    await nativeDavDownloadToLocal(
      conn,
      rf.fullPath,
      dstPath,
      (pct) => onProgress({ label, name: rf.name, pct, idx: done, total }),
      signal,
    );
  }

  return { uploaded: toUpload.length, downloaded: toDownload.length, skipped, added };
}
