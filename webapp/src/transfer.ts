import { davList, davOp } from "./api";
import {
  nativeDavDownloadToLocal,
  nativeDavRelayCopy,
  nativeLocalList,
  nativeLocalOp,
  nativeLocalUploadToDav,
} from "./native";
import type { ConflictPolicy } from "./store";
import { joinPath, parentPath, type Conn, type Entry, type FileRec } from "./types";

export interface TransferProgress {
  label: string;
  name: string;
  pct: number;
  idx: number;
  total: number;
}

interface FileTask {
  srcPath: string;
  dstPath: string;
  name: string;
  size: number;
}

function splitNameExt(filename: string): [string, string] {
  const dot = filename.lastIndexOf(".");
  if (dot <= 0) return [filename, ""];
  return [filename.slice(0, dot), filename.slice(dot)];
}

function resolveConflictPath(
  dstPath: string,
  existingNames: Set<string>,
  policy: ConflictPolicy,
): { action: "write"; path: string } | { action: "skip" } {
  const name = dstPath.split("/").pop() ?? dstPath;
  if (!existingNames.has(name)) {
    existingNames.add(name);
    return { action: "write", path: dstPath };
  }
  if (policy === "overwrite") return { action: "write", path: dstPath };
  if (policy === "skip") return { action: "skip" };
  const [stem, ext] = splitNameExt(name);
  const dir = parentPath(dstPath);
  for (let i = 1; i < 999; i += 1) {
    const candidate = `${stem} (${i})${ext}`;
    if (!existingNames.has(candidate)) {
      existingNames.add(candidate);
      return { action: "write", path: joinPath(dir, candidate) };
    }
  }
  return { action: "write", path: dstPath };
}

async function getRemoteDirNames(conn: Conn, dirCache: Map<string, Set<string>>, dir: string): Promise<Set<string>> {
  const hit = dirCache.get(dir);
  if (hit) return hit;
  try {
    const r = await davList(conn, dir);
    const set = new Set(r.entries.map((e) => e.name));
    dirCache.set(dir, set);
    return set;
  } catch {
    const set = new Set<string>();
    dirCache.set(dir, set);
    return set;
  }
}

async function getLocalDirNames(dirCache: Map<string, Set<string>>, dir: string): Promise<Set<string>> {
  const hit = dirCache.get(dir);
  if (hit) return hit;
  try {
    const list = await nativeLocalList(dir, true);
    const set = new Set(list.map((e) => e.name));
    dirCache.set(dir, set);
    return set;
  } catch {
    const set = new Set<string>();
    dirCache.set(dir, set);
    return set;
  }
}

export async function ensureRemoteDir(conn: Conn, dirPath: string): Promise<void> {
  if (!dirPath) return;
  try {
    await davOp(conn, "MKCOL", dirPath, undefined, true);
  } catch (e) {
    const msg = (e as Error).message || "";
    if (!msg.includes("已存在") && !msg.includes("405")) {
      throw e;
    }
  }
}

async function collectLocalTasks(
  entries: Entry[],
  remoteBaseDir: string,
  signal?: AbortSignal,
): Promise<{ dirsToCreate: string[]; files: FileTask[]; sourceDirs: string[] }> {
  const dirsToCreate: string[] = [];
  const files: FileTask[] = [];
  const sourceDirs: string[] = [];

  const walk = async (entry: Entry, targetParent: string) => {
    if (signal?.aborted) throw new Error("传输已取消");
    const targetPath = joinPath(targetParent, entry.name);
    if (!entry.dir) {
      files.push({ srcPath: entry.path, dstPath: targetPath, name: entry.name, size: entry.size });
      return;
    }
    dirsToCreate.push(targetPath);
    sourceDirs.push(entry.path);
    const children = await nativeLocalList(entry.path, true);
    for (const child of children) {
      await walk(child, targetPath);
    }
  };

  for (const e of entries) {
    await walk(e, remoteBaseDir);
  }
  return { dirsToCreate, files, sourceDirs };
}

async function collectCloudTasks(
  conn: Conn,
  entries: Entry[],
  destBaseDir: string,
  signal?: AbortSignal,
): Promise<{ dirsToCreate: string[]; files: FileTask[] }> {
  const dirsToCreate: string[] = [];
  const files: FileTask[] = [];
  const visited = new Set<string>();

  const walk = async (entry: Entry, targetParent: string) => {
    if (signal?.aborted) throw new Error("传输已取消");
    const targetPath = joinPath(targetParent, entry.name);
    if (!entry.dir) {
      files.push({ srcPath: entry.path, dstPath: targetPath, name: entry.name, size: entry.size });
      return;
    }
    if (visited.has(entry.path)) return;
    visited.add(entry.path);
    dirsToCreate.push(targetPath);
    const res = await davList(conn, entry.path);
    for (const child of res.entries) {
      await walk(child, targetPath);
    }
  };

  for (const e of entries) {
    await walk(e, destBaseDir);
  }
  return { dirsToCreate, files };
}

export async function transferLocalToCloud({
  entries,
  conn,
  remoteDestDir,
  move,
  conflict = "overwrite",
  onProgress,
  signal,
}: {
  entries: Entry[];
  conn: Conn;
  remoteDestDir: string;
  move: boolean;
  conflict?: ConflictPolicy;
  onProgress: (p: TransferProgress) => void;
  signal?: AbortSignal;
}): Promise<{ fileCount: number; skippedCount: number; dirCount: number; added: FileRec[] }> {
  const label = move ? `移动到 ${conn.name}` : `上传到 ${conn.name}`;
  onProgress({ label, name: "正在统计文件…", pct: 0, idx: 0, total: 0 });
  const { dirsToCreate, files, sourceDirs } = await collectLocalTasks(entries, remoteDestDir, signal);

  for (const dir of dirsToCreate) {
    if (signal?.aborted) throw new Error("传输已取消");
    await ensureRemoteDir(conn, dir);
  }

  const dirCache = new Map<string, Set<string>>();
  const added: FileRec[] = [];
  let skippedCount = 0;

  for (let i = 0; i < files.length; i += 1) {
    const f = files[i];
    if (signal?.aborted) throw new Error("传输已取消");
    let finalDst = f.dstPath;
    if (conflict !== "overwrite") {
      const existing = await getRemoteDirNames(conn, dirCache, parentPath(f.dstPath));
      const res = resolveConflictPath(f.dstPath, existing, conflict);
      if (res.action === "skip") {
        skippedCount += 1;
        continue;
      }
      finalDst = res.path;
    }
    onProgress({ label, name: f.name, pct: 0, idx: i + 1, total: files.length });
    await nativeLocalUploadToDav(
      f.srcPath,
      conn,
      finalDst,
      (pct) => onProgress({ label, name: f.name, pct, idx: i + 1, total: files.length }),
      move,
      signal,
    );
    added.push({ p: finalDst, s: f.size, m: Date.now() });
  }

  if (move && sourceDirs.length > 0 && skippedCount === 0 && !signal?.aborted) {
    const topDirs = entries.filter((e) => e.dir).map((e) => e.path);
    for (const dir of topDirs) {
      await nativeLocalOp("DELETE", dir).catch(() => {});
    }
  }

  return { fileCount: added.length, skippedCount, dirCount: dirsToCreate.length, added };
}

export async function transferCloudToLocal({
  entries,
  conn,
  localDestDir,
  move,
  conflict = "overwrite",
  onProgress,
  signal,
}: {
  entries: Entry[];
  conn: Conn;
  localDestDir: string;
  move: boolean;
  conflict?: ConflictPolicy;
  onProgress: (p: TransferProgress) => void;
  signal?: AbortSignal;
}): Promise<{ fileCount: number; skippedCount: number; dirCount: number; removed: string[]; removedDirs: string[] }> {
  const label = move ? "移动到本机" : "保存到本机";
  onProgress({ label, name: "正在统计云端文件…", pct: 0, idx: 0, total: 0 });
  const { dirsToCreate, files } = await collectCloudTasks(conn, entries, localDestDir, signal);

  for (const dir of dirsToCreate) {
    if (signal?.aborted) throw new Error("传输已取消");
    await nativeLocalOp("MKCOL", dir);
  }

  const dirCache = new Map<string, Set<string>>();
  let transferred = 0;
  let skippedCount = 0;

  for (let i = 0; i < files.length; i += 1) {
    const f = files[i];
    if (signal?.aborted) throw new Error("传输已取消");
    let finalDst = f.dstPath;
    if (conflict !== "overwrite") {
      const existing = await getLocalDirNames(dirCache, parentPath(f.dstPath));
      const res = resolveConflictPath(f.dstPath, existing, conflict);
      if (res.action === "skip") {
        skippedCount += 1;
        continue;
      }
      finalDst = res.path;
    }
    onProgress({ label, name: f.name, pct: 0, idx: i + 1, total: files.length });
    await nativeDavDownloadToLocal(
      conn,
      f.srcPath,
      finalDst,
      (pct) => onProgress({ label, name: f.name, pct, idx: i + 1, total: files.length }),
      signal,
    );
    transferred += 1;
  }

  const removed: string[] = [];
  const removedDirs: string[] = [];
  if (move && skippedCount === 0 && !signal?.aborted) {
    for (const e of entries) {
      await davOp(conn, "DELETE", e.path, undefined, e.dir);
      if (e.dir) removedDirs.push(e.path);
      else removed.push(e.path);
    }
  }

  return { fileCount: transferred, skippedCount, dirCount: dirsToCreate.length, removed, removedDirs };
}

export async function transferCloudToCloud({
  entries,
  srcConn,
  dstConn,
  remoteDestDir,
  move,
  conflict = "overwrite",
  onProgress,
  signal,
}: {
  entries: Entry[];
  srcConn: Conn;
  dstConn: Conn;
  remoteDestDir: string;
  move: boolean;
  conflict?: ConflictPolicy;
  onProgress: (p: TransferProgress) => void;
  signal?: AbortSignal;
}): Promise<{
  fileCount: number;
  skippedCount: number;
  dirCount: number;
  added: FileRec[];
  removed: string[];
  removedDirs: string[];
}> {
  const label = move ? `跨盘移动到 ${dstConn.name}` : `跨盘复制到 ${dstConn.name}`;
  onProgress({ label, name: "正在统计源文件…", pct: 0, idx: 0, total: 0 });
  const { dirsToCreate, files } = await collectCloudTasks(srcConn, entries, remoteDestDir, signal);

  for (const dir of dirsToCreate) {
    if (signal?.aborted) throw new Error("传输已取消");
    await ensureRemoteDir(dstConn, dir);
  }

  const dirCache = new Map<string, Set<string>>();
  const added: FileRec[] = [];
  let skippedCount = 0;

  for (let i = 0; i < files.length; i += 1) {
    const f = files[i];
    if (signal?.aborted) throw new Error("传输已取消");
    let finalDst = f.dstPath;
    if (conflict !== "overwrite") {
      const existing = await getRemoteDirNames(dstConn, dirCache, parentPath(f.dstPath));
      const res = resolveConflictPath(f.dstPath, existing, conflict);
      if (res.action === "skip") {
        skippedCount += 1;
        continue;
      }
      finalDst = res.path;
    }
    onProgress({ label, name: f.name, pct: 0, idx: i + 1, total: files.length });
    await nativeDavRelayCopy(
      srcConn,
      f.srcPath,
      dstConn,
      finalDst,
      (pct) => onProgress({ label, name: f.name, pct, idx: i + 1, total: files.length }),
      signal,
    );
    added.push({ p: finalDst, s: f.size, m: Date.now() });
  }

  const removed: string[] = [];
  const removedDirs: string[] = [];
  if (move && skippedCount === 0 && !signal?.aborted) {
    for (const e of entries) {
      await davOp(srcConn, "DELETE", e.path, undefined, e.dir);
      if (e.dir) removedDirs.push(e.path);
      else removed.push(e.path);
    }
  }

  return { fileCount: added.length, skippedCount, dirCount: dirsToCreate.length, added, removed, removedDirs };
}
