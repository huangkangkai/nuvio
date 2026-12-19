import {
  isNative,
  nativeDownload,
  nativeList,
  nativeMediaUrl,
  nativeOp,
  nativeOpenFile,
  nativeReadText,
  nativeShareFile,
  nativeTest,
  nativeUpload,
} from "./native";
import type { Conn, Entry, ListResult, Quota } from "./types";

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON error body */
  }
  if (!res.ok) {
    const message =
      data && typeof data === "object" && "error" in data
        ? String((data as { error: unknown }).error)
        : `请求失败(${res.status})`;
    throw new Error(message);
  }
  return data as T;
}

const connPayload = (conn: Conn) => ({
  url: conn.url,
  username: conn.username,
  password: conn.password,
  insecure: conn.insecure === true,
});

export function davList(conn: Conn, path: string): Promise<ListResult> {
  if (isNative()) return nativeList(conn, path, 1);
  return post("/api/dav/list", { conn: connPayload(conn), path });
}

export function davTest(conn: Conn): Promise<{ ok: boolean; quota: Quota | null }> {
  if (isNative()) return nativeTest(conn);
  return post("/api/dav/test", { conn: connPayload(conn) });
}

export function davOp(
  conn: Conn,
  method: "MKCOL" | "DELETE" | "MOVE" | "COPY",
  path: string,
  dest?: string,
  isDir?: boolean,
): Promise<{ ok: boolean }> {
  if (isNative()) return nativeOp(conn, method, path, dest, isDir);
  return post("/api/dav/op", { conn: connPayload(conn), method, path, dest, isDir: Boolean(isDir) });
}

/** Web: short-lived proxy ticket URL. Native: direct WebDAV URL (auth handled natively). */
export async function davTicketUrl(conn: Conn, path: string): Promise<string> {
  if (isNative()) return nativeMediaUrl(conn, path);
  const { url } = await post<{ url: string }>("/api/dav/ticket", {
    conn: connPayload(conn),
    path,
  });
  return url;
}

export async function readText(conn: Conn, path: string): Promise<string> {
  if (isNative()) return nativeReadText(conn, path);
  const url = await davTicketUrl(conn, path);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`读取失败(${res.status})`);
  return res.text();
}

export async function writeText(conn: Conn, path: string, content: string): Promise<void> {
  if (isNative()) {
    const { nativeWriteDavText } = await import("./native");
    await nativeWriteDavText(conn, path, content);
    return;
  }
  const name = path.split("/").pop() || "file.txt";
  const file = new File([content], name, { type: "text/plain; charset=utf-8" });
  await uploadFile(conn, path, file, () => {});
}

export async function downloadEntry(conn: Conn, entry: Entry): Promise<void> {
  if (isNative()) {
    const r = nativeDownload(conn, entry.path, entry.name);
    if (!r.ok) throw new Error(r.error ?? "下载失败");
    return;
  }
  const url = await davTicketUrl(conn, entry.path);
  const a = document.createElement("a");
  a.href = `${url}?dl=1`;
  a.download = entry.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export async function openEntryExternal(conn: Conn, entry: Entry): Promise<void> {
  if (isNative()) {
    const r = nativeOpenFile(conn, entry.path, entry.name);
    if (!r.ok) throw new Error(r.error ?? "打开失败");
    return;
  }
  await downloadEntry(conn, entry);
}

export async function shareEntryExternal(conn: Conn, entry: Entry): Promise<void> {
  if (isNative()) {
    const r = nativeShareFile(conn, entry.path, entry.name);
    if (!r.ok) throw new Error(r.error ?? "分享失败");
    return;
  }
  await downloadEntry(conn, entry);
}

function b64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function uploadFile(
  conn: Conn,
  path: string,
  file: File,
  onProgress: (pct: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (isNative()) return nativeUpload(conn, path, file, onProgress, signal);
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("上传已取消"));
      return;
    }
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    xhr.open("POST", "/api/dav/upload");
    xhr.setRequestHeader("x-dav-conn", b64(JSON.stringify(connPayload(conn))));
    xhr.setRequestHeader("x-dav-path", encodeURIComponent(path));
    xhr.setRequestHeader(
      "content-type",
      file.type || "application/octet-stream",
    );
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        resolve();
        return;
      }
      let message = `上传失败(${xhr.status})`;
      try {
        const data = JSON.parse(xhr.responseText);
        if (data?.error) message = String(data.error);
      } catch {
        /* keep default */
      }
      reject(new Error(message));
    };
    xhr.onerror = () => {
      cleanup();
      reject(new Error("网络错误,上传中断"));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new Error("上传已取消"));
    };
    xhr.send(file);
  });
}
