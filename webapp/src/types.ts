export interface Conn {
  id: string;
  name: string;
  url: string;
  username: string;
  password: string;
  /** User opted in to allow self-signed / invalid TLS certificates. */
  insecure?: boolean;
}

export interface Entry {
  name: string;
  path: string;
  dir: boolean;
  size: number;
  mtime: number;
}

export interface Quota {
  used: number;
  total: number | null;
}

export interface ListResult {
  entries: Entry[];
  quota: Quota | null;
}

/** Compact file record kept in the scan index. */
export interface FileRec {
  p: string;
  s: number;
  m: number;
}

export interface CatStat {
  n: number;
  s: number;
}

export interface ScanIndex {
  ts: number;
  /** Capped file list powering "recent" and search. */
  files: FileRec[];
  dirCount: number;
  /** Aggregates over ALL scanned files (accurate beyond the list cap). */
  fileCount: number;
  totalSize: number;
  catStats: Record<string, CatStat>;
  truncated: boolean;
  /** Scan was interrupted; aggregates may be incomplete. */
  partial?: boolean;
  /** Directories that failed to list (permission/network). */
  failedDirs?: number;
  quota: Quota | null;
}

export type Category =
  | "image"
  | "video"
  | "audio"
  | "doc"
  | "app"
  | "archive"
  | "other";

export const CATEGORY_META: Record<
  Exclude<Category, "other">,
  { label: string; color: string }
> = {
  image: { label: "图片", color: "#1A73E8" },
  video: { label: "视频", color: "#673AB7" },
  audio: { label: "音频", color: "#FF9800" },
  doc: { label: "文档", color: "#03A9F4" },
  app: { label: "安装包", color: "#4CAF50" },
  archive: { label: "压缩包", color: "#8D6E63" },
};

const EXT_MAP: Record<string, Category> = {};
const register = (cat: Category, exts: string) => {
  for (const e of exts.split(" ")) EXT_MAP[e] = cat;
};
register("image", "jpg jpeg png gif webp bmp svg heic heif avif tif tiff ico raw");
register("video", "mp4 mkv avi mov wmv flv webm m4v ts rmvb rm 3gp mpg mpeg");
register("audio", "mp3 flac wav aac ogg m4a wma opus amr mid midi ape");
register("doc", "doc docx xls xlsx ppt pptx pdf txt md csv json log xml html htm epub mobi rtf pages numbers key");
register("app", "apk ipa exe dmg msi deb rpm appimage");
register("archive", "zip rar 7z tar gz bz2 xz iso img lz4 zst");

export function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

export function categoryOf(name: string): Category {
  return EXT_MAP[extOf(name)] ?? "other";
}

export const CAT_COLOR: Record<Category, string> = {
  image: "#1A73E8",
  video: "#673AB7",
  audio: "#FF9800",
  doc: "#03A9F4",
  app: "#4CAF50",
  archive: "#8D6E63",
  other: "#90A0B7",
};

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  const digits = v >= 100 || i === 0 ? 0 : v >= 10 ? 1 : 2;
  return `${v.toFixed(digits)} ${units[i]}`;
}

export function formatDate(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const now = new Date();
  const pad = (x: number) => String(x).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  const yesterday = new Date(now.getTime() - 86400_000);
  if (d.toDateString() === yesterday.toDateString()) return `昨天 ${hm}`;
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
}

export function parentPath(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

export function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export type SortMode = "name" | "size" | "time";
export type SortOrder = "asc" | "desc";

export function sortEntries(
  entries: Entry[],
  mode: SortMode,
  order: SortOrder = mode === "name" ? "asc" : "desc",
): Entry[] {
  const dir = order === "asc" ? 1 : -1;
  const arr = [...entries];
  arr.sort((a, b) => {
    if (a.dir !== b.dir) return a.dir ? -1 : 1;
    if (mode === "size") return (a.size - b.size) * dir || a.name.localeCompare(b.name, "zh");
    if (mode === "time") return (a.mtime - b.mtime) * dir || a.name.localeCompare(b.name, "zh");
    return a.name.localeCompare(b.name, "zh") * dir;
  });
  return arr;
}
