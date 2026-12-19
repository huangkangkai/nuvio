/**
 * Native bridge backend for the Android APK. All WebDAV traffic goes through
 * the native layer (no CORS, credentials stay on device). Network calls are
 * async: native runs them on background threads and resolves JS promises via
 * window.__davResolve, keeping the UI responsive. Media previews load the
 * WebDAV URL directly; the native WebView answers Basic-auth challenges.
 */
import {
  PROPFIND_BODY,
  basicAuth,
  buildDavUrl,
  davStatusError,
  mapListResult,
  normalizeBase,
  parseMultistatus,
} from "./dav";
import type { Conn, ListResult, Quota } from "./types";

export interface NativePickedFile {
  uriId: string;
  name: string;
  size: number;
  type: string;
}

export interface LocalStatus {
  granted: boolean;
  root: string;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
}

export interface ZipEntryItem {
  path: string;
  dir: boolean;
  size: number;
  mtime: number;
}

export interface PdfDocInfo {
  docId: string;
  pageCount: number;
  baseUrl: string;
}

export interface DavNativeBridge {
  requestAsync(id: number, method: string, url: string, headersJson: string, body: string | null, insecure: boolean): void;
  uploadStart(url: string, headersJson: string, totalSize: number, insecure: boolean): string;
  uploadChunkAsync(id: number, base64: string): void;
  uploadFinishAsync(id: number): void;
  uploadAbort(): void;
  pickFilesAsync?(id: number): void;
  uploadUriAsync?(id: number, uriId: string, url: string, headersJson: string, insecure: boolean): void;
  releasePickedUri?(uriId: string): void;
  consumeSharedFiles?(): string;
  download(url: string, authHeader: string, filename: string, insecure: boolean): string;
  openFile?(url: string, authHeader: string, filename: string, insecure: boolean): string;
  shareFile?(url: string, authHeader: string, filename: string, insecure: boolean): string;
  saveTextFile?(filename: string, content: string): string;
  readSecure?(key: string): string;
  writeSecure?(key: string, value: string): boolean;
  setTheme?(mode: string): void;
  mediaTicket(connJson: string, path: string): string;
  setAuth(host: string, username: string, password: string, insecure: boolean): void;
  clearAuth(): void;
  exitApp(): void;
  localStatus?(): string;
  requestLocalPermission?(): void;
  localListAsync?(id: number, relPath: string, showHidden: boolean): void;
  localOpAsync?(id: number, op: string, relPath: string, destRelPath: string | null): void;
  localReadTextAsync?(id: number, relPath: string): void;
  localWriteTextAsync?(id: number, relPath: string, text: string): void;
  localMediaTicket?(relPath: string): string;
  localOpenFile?(relPath: string): string;
  localShareFile?(relPath: string): string;
  localUploadToDavAsync?(
    id: number,
    localRelPath: string,
    url: string,
    headersJson: string,
    insecure: boolean,
    deleteAfter: boolean,
  ): void;
  davDownloadToLocalAsync?(
    id: number,
    url: string,
    authHeader: string,
    localDestRelPath: string,
    insecure: boolean,
  ): void;
  davRelayCopyAsync?(
    id: number,
    srcUrl: string,
    srcAuth: string,
    srcInsecure: boolean,
    dstUrl: string,
    dstAuth: string,
    dstInsecure: boolean,
  ): void;
  zipListAsync?(id: number, mode: string, target: string, authHeader: string, insecure: boolean): void;
  zipExtractLocalAsync?(id: number, zipRelPath: string, destDirRelPath: string): void;
  zipCreateLocalAsync?(id: number, srcRelPathsJson: string, destZipRelPath: string): void;
  pdfOpenAsync?(id: number, mode: string, target: string, authHeader: string, insecure: boolean): void;
  pdfClose?(docId: string): void;
}

declare global {
  interface Window {
    DavNative?: DavNativeBridge;
    __onNativeBack?: () => void;
    __onNativeResume?: () => void;
    __onNativeShare?: () => void;
    __davResolve?: (id: number, json: string) => void;
    __davUploadProgress?: (id: number, pct: number) => void;
  }
}

export function isNative(): boolean {
  return typeof window !== "undefined" && !!window.DavNative;
}

export function hasLocalStorage(): boolean {
  return isNative() && typeof window.DavNative?.localListAsync === "function";
}

export function hasNativePdf(): boolean {
  return isNative() && typeof window.DavNative?.pdfOpenAsync === "function";
}

export function hasNativeZip(): boolean {
  return isNative() && typeof window.DavNative?.zipListAsync === "function";
}

export function hasNativeUriUpload(): boolean {
  return isNative() && typeof window.DavNative?.pickFilesAsync === "function" && typeof window.DavNative?.uploadUriAsync === "function";
}

function bridge(): DavNativeBridge {
  const b = window.DavNative;
  if (!b) throw new Error("原生桥接不可用");
  return b;
}

/* Async call registry: native resolves promises by id. */
const pending = new Map<number, (json: string) => void>();
const uploadProgressListeners = new Map<number, (pct: number) => void>();
const resumeListeners = new Set<() => void>();
const shareListeners = new Set<() => void>();
let callSeq = 0;

if (typeof window !== "undefined") {
  window.__davResolve = (id, json) => {
    uploadProgressListeners.delete(id);
    const cb = pending.get(id);
    if (cb) {
      pending.delete(id);
      cb(json);
    }
  };
  window.__davUploadProgress = (id, pct) => {
    const fn = uploadProgressListeners.get(id);
    if (fn) fn(pct);
  };
  window.__onNativeResume = () => {
    for (const fn of resumeListeners) fn();
  };
  window.__onNativeShare = () => {
    for (const fn of shareListeners) fn();
  };
}

export function subscribeNativeResume(fn: () => void): () => void {
  resumeListeners.add(fn);
  return () => resumeListeners.delete(fn);
}

export function subscribeNativeShare(fn: () => void): () => void {
  shareListeners.add(fn);
  return () => shareListeners.delete(fn);
}

function callAsync(start: (id: number) => void): Promise<string> {
  return new Promise((resolve) => {
    const id = ++callSeq;
    pending.set(id, resolve);
    start(id);
  });
}

function parseRes<T>(json: string): T {
  try {
    return JSON.parse(json) as T;
  } catch {
    throw new Error("原生响应解析失败");
  }
}

interface RequestRes {
  status: number;
  bodyText: string;
  error?: string;
}

function authHeaders(conn: Conn, extra: Record<string, string> = {}): Record<string, string> {
  const headers = { ...extra };
  const auth = basicAuth(conn.username, conn.password);
  if (auth) headers.Authorization = auth;
  return headers;
}

export function nativeSetAuth(conn: Conn | null): void {
  if (!isNative()) return;
  if (!conn) {
    bridge().clearAuth();
    return;
  }
  try {
    const u = new URL(conn.url.trim());
    bridge().setAuth(u.host, conn.username, conn.password, conn.insecure === true);
  } catch {
    bridge().clearAuth();
  }
}

export async function nativeList(conn: Conn, path: string, depth: 0 | 1 = 1): Promise<ListResult> {
  const base = normalizeBase(conn.url);
  const url = buildDavUrl(base, path, true);
  const headers = authHeaders(conn, {
    Depth: String(depth),
    "Content-Type": "application/xml; charset=utf-8",
  });
  const res = parseRes<RequestRes>(
    await callAsync((id) =>
      bridge().requestAsync(id, "PROPFIND", url, JSON.stringify(headers), PROPFIND_BODY, conn.insecure === true),
    ),
  );
  if (res.error) throw new Error(res.error);
  if (res.status !== 207) throw davStatusError(res.status, "list");
  return mapListResult(parseMultistatus(res.bodyText), base, path, depth);
}

export async function nativeTest(conn: Conn): Promise<{ ok: boolean; quota: Quota | null }> {
  const r = await nativeList(conn, "", 0);
  return { ok: true, quota: r.quota };
}

export async function nativeOp(
  conn: Conn,
  method: "MKCOL" | "DELETE" | "MOVE" | "COPY",
  path: string,
  dest?: string,
  isDir?: boolean,
): Promise<{ ok: boolean }> {
  const base = normalizeBase(conn.url);
  const dirSlash = Boolean(isDir || method === "MKCOL");
  const headers: Record<string, string> = {};
  if (method === "MOVE" || method === "COPY") {
    if (!dest) throw new Error("缺少目标路径");
    headers.Destination = buildDavUrl(base, dest, dirSlash);
    headers.Overwrite = "F";
  }
  const res = parseRes<RequestRes>(
    await callAsync((id) =>
      bridge().requestAsync(
        id,
        method,
        buildDavUrl(base, path, dirSlash),
        JSON.stringify(authHeaders(conn, headers)),
        null,
        conn.insecure === true,
      ),
    ),
  );
  if (res.error) throw new Error(res.error);
  if (res.status === 0 || res.status >= 400) throw davStatusError(res.status, "op");
  return { ok: true };
}

/** Local streaming proxy URL; native handles auth/redirects/Range. */
export function nativeMediaUrl(conn: Conn, path: string): string {
  const url = bridge().mediaTicket(
    JSON.stringify({
      url: conn.url,
      username: conn.username,
      password: conn.password,
      insecure: conn.insecure === true,
    }),
    path,
  );
  if (!url) throw new Error("无法创建预览通道");
  return url;
}

export async function nativeReadText(conn: Conn, path: string): Promise<string> {
  const url = buildDavUrl(normalizeBase(conn.url), path);
  const res = parseRes<RequestRes>(
    await callAsync((id) =>
      bridge().requestAsync(id, "GET", url, JSON.stringify(authHeaders(conn)), null, conn.insecure === true),
    ),
  );
  if (res.error) throw new Error(res.error);
  if (res.status === 0 || res.status >= 400) throw davStatusError(res.status, "list");
  return res.bodyText;
}

const CHUNK_SIZE = 3 * 1024 * 1024;

function bufToB64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  const STEP = 0x8000;
  for (let i = 0; i < bytes.length; i += STEP) {
    bin += String.fromCharCode(...bytes.subarray(i, i + STEP));
  }
  return btoa(bin);
}

export async function nativeUpload(
  conn: Conn,
  path: string,
  file: File,
  onProgress: (pct: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) throw new Error("上传已取消");
  const url = buildDavUrl(normalizeBase(conn.url), path);
  const headers = authHeaders(conn, {
    "Content-Type": file.type || "application/octet-stream",
  });
  const start = parseRes<{ ok: boolean; error?: string }>(
    bridge().uploadStart(url, JSON.stringify(headers), file.size, conn.insecure === true),
  );
  if (!start.ok) throw new Error(start.error ?? "上传初始化失败");
  const onAbort = () => bridge().uploadAbort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    let offset = 0;
    while (offset < file.size) {
      if (signal?.aborted) throw new Error("上传已取消");
      const buf = await file.slice(offset, offset + CHUNK_SIZE).arrayBuffer();
      if (signal?.aborted) throw new Error("上传已取消");
      const r = parseRes<{ ok: boolean; error?: string }>(
        await callAsync((id) => bridge().uploadChunkAsync(id, bufToB64(buf))),
      );
      if (signal?.aborted) throw new Error("上传已取消");
      if (!r.ok) throw new Error(r.error ?? "上传中断");
      offset += CHUNK_SIZE;
      onProgress(Math.min(100, Math.round((offset / file.size) * 100)));
    }
    if (signal?.aborted) throw new Error("上传已取消");
    const fin = parseRes<{ status: number; error?: string }>(
      await callAsync((id) => bridge().uploadFinishAsync(id)),
    );
    if (signal?.aborted) throw new Error("上传已取消");
    if (fin.error) throw new Error(fin.error);
    if (fin.status === 0 || fin.status >= 400) throw davStatusError(fin.status, "upload");
    onProgress(100);
  } catch (e) {
    bridge().uploadAbort();
    throw e;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

export function nativeDownload(
  conn: Conn,
  path: string,
  filename: string,
): { ok: boolean; error?: string } {
  const url = buildDavUrl(normalizeBase(conn.url), path);
  const auth = basicAuth(conn.username, conn.password) ?? "";
  return parseRes<{ ok: boolean; error?: string }>(
    bridge().download(url, auth, filename, conn.insecure === true),
  );
}

export function nativeOpenFile(
  conn: Conn,
  path: string,
  filename: string,
): { ok: boolean; error?: string } {
  const b = bridge();
  const url = buildDavUrl(normalizeBase(conn.url), path);
  const auth = basicAuth(conn.username, conn.password) ?? "";
  const fn = b.openFile ? b.openFile.bind(b) : b.download.bind(b);
  return parseRes<{ ok: boolean; error?: string }>(
    fn(url, auth, filename, conn.insecure === true),
  );
}

export function nativeShareFile(
  conn: Conn,
  path: string,
  filename: string,
): { ok: boolean; error?: string } {
  const b = bridge();
  if (!b.shareFile) return { ok: false, error: "当前版本不支持系统分享" };
  const url = buildDavUrl(normalizeBase(conn.url), path);
  const auth = basicAuth(conn.username, conn.password) ?? "";
  return parseRes<{ ok: boolean; error?: string }>(
    b.shareFile(url, auth, filename, conn.insecure === true),
  );
}

export async function nativePickFiles(): Promise<NativePickedFile[]> {
  const b = bridge();
  if (!b.pickFilesAsync) return [];
  const res = parseRes<{ ok: boolean; files?: NativePickedFile[]; error?: string }>(
    await callAsync((id) => b.pickFilesAsync!(id)),
  );
  if (!res.ok) throw new Error(res.error ?? "无法选择文件");
  return res.files ?? [];
}

export function nativeReleasePickedUri(uriId: string): void {
  if (!isNative()) return;
  window.DavNative?.releasePickedUri?.(uriId);
}

export async function nativeUploadUri(
  conn: Conn,
  path: string,
  file: NativePickedFile,
  onProgress: (pct: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    nativeReleasePickedUri(file.uriId);
    throw new Error("上传已取消");
  }
  const b = bridge();
  if (!b.uploadUriAsync) throw new Error("原生流式上传不可用");
  const url = buildDavUrl(normalizeBase(conn.url), path);
  const headers = authHeaders(conn, {
    "Content-Type": file.type || "application/octet-stream",
  });
  const onAbort = () => b.uploadAbort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = parseRes<{ status: number; error?: string }>(
      await callAsync((id) => {
        uploadProgressListeners.set(id, onProgress);
        b.uploadUriAsync!(id, file.uriId, url, JSON.stringify(headers), conn.insecure === true);
      }),
    );
    if (signal?.aborted) throw new Error("上传已取消");
    if (res.error) throw new Error(res.error);
    if (res.status === 0 || res.status >= 400) throw davStatusError(res.status, "upload");
    onProgress(100);
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

export function nativeSaveTextFile(filename: string, content: string): { ok: boolean; error?: string } {
  const b = bridge();
  if (!b.saveTextFile) return { ok: false, error: "当前版本不支持导出文件" };
  return parseRes<{ ok: boolean; error?: string }>(b.saveTextFile(filename, content));
}

export function nativeReadSecure(key: string): string | null {
  if (!isNative()) return null;
  try {
    const raw = window.DavNative?.readSecure?.(key);
    return raw ? raw : null;
  } catch {
    return null;
  }
}

export function nativeWriteSecure(key: string, value: string): boolean {
  if (!isNative()) return false;
  try {
    return window.DavNative?.writeSecure?.(key, value) === true;
  } catch {
    return false;
  }
}

export function nativeSetTheme(mode: "system" | "light" | "dark"): void {
  if (!isNative()) return;
  try {
    window.DavNative?.setTheme?.(mode);
  } catch {
    /* ignore */
  }
}

export function nativeLocalStatus(): LocalStatus {
  if (!hasLocalStorage()) {
    return { granted: false, root: "", totalBytes: 0, freeBytes: 0, usedBytes: 0 };
  }
  try {
    const raw = window.DavNative?.localStatus?.();
    if (raw) return JSON.parse(raw) as LocalStatus;
  } catch {
    /* ignore */
  }
  return { granted: false, root: "", totalBytes: 0, freeBytes: 0, usedBytes: 0 };
}

export function nativeRequestLocalPermission(): void {
  if (!hasLocalStorage()) return;
  window.DavNative?.requestLocalPermission?.();
}

export async function nativeLocalList(
  path: string,
  showHidden = false,
): Promise<{ name: string; path: string; dir: boolean; size: number; mtime: number }[]> {
  const b = bridge();
  if (!b.localListAsync) throw new Error("当前版本不支持读取本机存储");
  const res = parseRes<{
    ok?: boolean;
    entries?: { name: string; path: string; dir: boolean; size: number; mtime: number }[];
    error?: string;
  }>(await callAsync((id) => b.localListAsync!(id, path, showHidden)));
  if (res.error) throw new Error(res.error);
  return res.entries ?? [];
}

export async function nativeLocalOp(
  op: "MKCOL" | "DELETE" | "MOVE" | "COPY",
  path: string,
  dest?: string,
): Promise<void> {
  const b = bridge();
  if (!b.localOpAsync) throw new Error("当前版本不支持本地文件操作");
  const res = parseRes<{ ok?: boolean; error?: string }>(
    await callAsync((id) => b.localOpAsync!(id, op, path, dest ?? null)),
  );
  if (res.error || res.ok === false) throw new Error(res.error ?? "本地操作失败");
}

export async function nativeLocalReadText(path: string): Promise<string> {
  const b = bridge();
  if (!b.localReadTextAsync) throw new Error("当前版本不支持读取本地文本");
  const res = parseRes<{ ok?: boolean; text?: string; error?: string }>(
    await callAsync((id) => b.localReadTextAsync!(id, path)),
  );
  if (res.error) throw new Error(res.error);
  return res.text ?? "";
}

export function nativeLocalMediaUrl(path: string): string {
  const b = bridge();
  const url = b.localMediaTicket?.(path) ?? "";
  if (!url) throw new Error("无法读取本地媒体文件");
  return url;
}

export function nativeLocalOpenFile(path: string): { ok: boolean; error?: string } {
  const b = bridge();
  if (!b.localOpenFile) return { ok: false, error: "当前版本不支持打开本地文件" };
  return parseRes<{ ok: boolean; error?: string }>(b.localOpenFile(path));
}

export function nativeLocalShareFile(path: string): { ok: boolean; error?: string } {
  const b = bridge();
  if (!b.localShareFile) return { ok: false, error: "当前版本不支持分享本地文件" };
  return parseRes<{ ok: boolean; error?: string }>(b.localShareFile(path));
}

export async function nativeLocalUploadToDav(
  localRelPath: string,
  conn: Conn,
  remotePath: string,
  onProgress: (pct: number) => void,
  deleteAfter = false,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) throw new Error("传输已取消");
  const b = bridge();
  if (!b.localUploadToDavAsync) throw new Error("原生本地上传不可用");
  const url = buildDavUrl(normalizeBase(conn.url), remotePath);
  const headers = authHeaders(conn);
  const onAbort = () => b.uploadAbort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = parseRes<{ status?: number; error?: string }>(
      await callAsync((id) => {
        uploadProgressListeners.set(id, onProgress);
        b.localUploadToDavAsync!(
          id,
          localRelPath,
          url,
          JSON.stringify(headers),
          conn.insecure === true,
          deleteAfter,
        );
      }),
    );
    if (signal?.aborted) throw new Error("传输已取消");
    if (res.error) throw new Error(res.error);
    const status = res.status ?? 0;
    if (status === 0 || status >= 400) throw davStatusError(status, "upload");
    onProgress(100);
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function nativeDavDownloadToLocal(
  conn: Conn,
  remotePath: string,
  localDestRelPath: string,
  onProgress: (pct: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) throw new Error("传输已取消");
  const b = bridge();
  if (!b.davDownloadToLocalAsync) throw new Error("原生云端下载到本地不可用");
  const url = buildDavUrl(normalizeBase(conn.url), remotePath);
  const auth = basicAuth(conn.username, conn.password) ?? "";
  const onAbort = () => b.uploadAbort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = parseRes<{ ok?: boolean; status?: number; error?: string }>(
      await callAsync((id) => {
        uploadProgressListeners.set(id, onProgress);
        b.davDownloadToLocalAsync!(id, url, auth, localDestRelPath, conn.insecure === true);
      }),
    );
    if (signal?.aborted) throw new Error("传输已取消");
    if (res.error || res.ok === false) throw new Error(res.error ?? "下载失败");
    onProgress(100);
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

export function nativeConsumeSharedFiles(): NativePickedFile[] {
  if (!isNative()) return [];
  try {
    const raw = window.DavNative?.consumeSharedFiles?.();
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as NativePickedFile[]) : [];
  } catch {
    return [];
  }
}

export async function nativeLocalWriteText(path: string, text: string): Promise<void> {
  const b = bridge();
  if (!b.localWriteTextAsync) throw new Error("当前版本不支持保存本地文本");
  const res = parseRes<{ ok?: boolean; error?: string }>(
    await callAsync((id) => b.localWriteTextAsync!(id, path, text)),
  );
  if (res.error || res.ok === false) throw new Error(res.error ?? "保存失败");
}

export async function nativeWriteDavText(conn: Conn, path: string, text: string): Promise<void> {
  const url = buildDavUrl(normalizeBase(conn.url), path);
  const headers = authHeaders(conn, { "Content-Type": "text/plain; charset=utf-8" });
  const res = parseRes<RequestRes>(
    await callAsync((id) =>
      bridge().requestAsync(id, "PUT", url, JSON.stringify(headers), text, conn.insecure === true),
    ),
  );
  if (res.error) throw new Error(res.error);
  if (res.status === 0 || res.status >= 400) throw davStatusError(res.status, "upload");
}

export async function nativeDavRelayCopy(
  srcConn: Conn,
  srcPath: string,
  dstConn: Conn,
  dstPath: string,
  onProgress: (pct: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) throw new Error("传输已取消");
  const b = bridge();
  if (!b.davRelayCopyAsync) throw new Error("当前版本不支持跨网盘直传");
  const srcUrl = buildDavUrl(normalizeBase(srcConn.url), srcPath);
  const dstUrl = buildDavUrl(normalizeBase(dstConn.url), dstPath);
  const srcAuth = basicAuth(srcConn.username, srcConn.password) ?? "";
  const dstAuth = basicAuth(dstConn.username, dstConn.password) ?? "";
  const onAbort = () => b.uploadAbort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = parseRes<{ status?: number; error?: string }>(
      await callAsync((id) => {
        uploadProgressListeners.set(id, onProgress);
        b.davRelayCopyAsync!(
          id,
          srcUrl,
          srcAuth,
          srcConn.insecure === true,
          dstUrl,
          dstAuth,
          dstConn.insecure === true,
        );
      }),
    );
    if (signal?.aborted) throw new Error("传输已取消");
    if (res.error) throw new Error(res.error);
    const status = res.status ?? 0;
    if (status === 0 || status >= 400) throw davStatusError(status, "upload");
    onProgress(100);
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function nativeZipList(
  source: { kind: "local"; path: string } | { kind: "dav"; conn: Conn; path: string },
): Promise<ZipEntryItem[]> {
  const b = bridge();
  if (!b.zipListAsync) throw new Error("当前版本不支持查看压缩包");
  const mode = source.kind;
  const target =
    source.kind === "local"
      ? source.path
      : buildDavUrl(normalizeBase(source.conn.url), source.path);
  const auth = source.kind === "dav" ? (basicAuth(source.conn.username, source.conn.password) ?? "") : "";
  const insecure = source.kind === "dav" ? source.conn.insecure === true : false;
  const res = parseRes<{ ok?: boolean; entries?: ZipEntryItem[]; error?: string }>(
    await callAsync((id) => b.zipListAsync!(id, mode, target, auth, insecure)),
  );
  if (res.error || res.ok === false) throw new Error(res.error ?? "读取压缩包失败");
  return res.entries ?? [];
}

export async function nativeZipExtractLocal(zipRelPath: string, destDirRelPath: string): Promise<number> {
  const b = bridge();
  if (!b.zipExtractLocalAsync) throw new Error("当前版本不支持解压");
  const res = parseRes<{ ok?: boolean; count?: number; error?: string }>(
    await callAsync((id) => b.zipExtractLocalAsync!(id, zipRelPath, destDirRelPath)),
  );
  if (res.error || res.ok === false) throw new Error(res.error ?? "解压失败");
  return res.count ?? 0;
}

export async function nativeZipCreateLocal(srcRelPaths: string[], destZipRelPath: string): Promise<void> {
  const b = bridge();
  if (!b.zipCreateLocalAsync) throw new Error("当前版本不支持压缩");
  const res = parseRes<{ ok?: boolean; error?: string }>(
    await callAsync((id) => b.zipCreateLocalAsync!(id, JSON.stringify(srcRelPaths), destZipRelPath)),
  );
  if (res.error || res.ok === false) throw new Error(res.error ?? "压缩失败");
}

export async function nativePdfOpen(
  source: { kind: "local"; path: string } | { kind: "dav"; conn: Conn; path: string },
): Promise<PdfDocInfo> {
  const b = bridge();
  if (!b.pdfOpenAsync) throw new Error("当前版本不支持内置 PDF 渲染");
  const mode = source.kind;
  const target =
    source.kind === "local"
      ? source.path
      : buildDavUrl(normalizeBase(source.conn.url), source.path);
  const auth = source.kind === "dav" ? (basicAuth(source.conn.username, source.conn.password) ?? "") : "";
  const insecure = source.kind === "dav" ? source.conn.insecure === true : false;
  const res = parseRes<{ ok?: boolean; docId?: string; pageCount?: number; baseUrl?: string; error?: string }>(
    await callAsync((id) => b.pdfOpenAsync!(id, mode, target, auth, insecure)),
  );
  if (res.error || !res.docId || !res.baseUrl) throw new Error(res.error ?? "无法打开 PDF");
  return { docId: res.docId, pageCount: res.pageCount ?? 0, baseUrl: res.baseUrl };
}

export function nativePdfClose(docId: string): void {
  if (!isNative() || !docId) return;
  window.DavNative?.pdfClose?.(docId);
}
