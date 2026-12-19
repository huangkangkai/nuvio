import { isNative, nativeReadSecure, nativeSetTheme, nativeWriteSecure } from "./native";
import { categoryOf, type Category, type Conn, type ScanIndex, type SortMode, type SortOrder } from "./types";

const CONNS_KEY = "wdav.connections.v1";
const SECURE_CONNS_KEY = "connections_v1";
const ACTIVE_KEY = "wdav.active.v1";
const SORT_KEY = "wdav.sort.v1";
const SORT_ORDER_KEY = "wdav.sortOrder.v1";
const CATS_KEY = "wdav.cats.v1";
const THUMBS_KEY = "wdav.thumbs.v1";
const VIEW_KEY = "wdav.view.v1";
const THEME_KEY = "wdav.theme.v1";
const ALL_CATS: Exclude<Category, "other">[] = [
  "image",
  "video",
  "audio",
  "doc",
  "app",
  "archive",
];
const indexKey = (id: string) => `wdav.index.v1.${id}`;

export type ViewMode = "list" | "grid";
export type ThemeMode = "system" | "light" | "dark";

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or unavailable — non-fatal */
  }
}

function sanitizeConns(list: unknown): Conn[] {
  return Array.isArray(list)
    ? list.filter((c): c is Conn => Boolean(c && typeof c === "object" && (c as Conn).id && (c as Conn).url))
    : [];
}

export function loadConns(): Conn[] {
  if (isNative()) {
    const secureRaw = nativeReadSecure(SECURE_CONNS_KEY);
    if (secureRaw) {
      try {
        return sanitizeConns(JSON.parse(secureRaw));
      } catch {
        /* fallback to legacy localStorage */
      }
    }
    const legacy = sanitizeConns(readJson<Conn[]>(CONNS_KEY));
    if (legacy.length > 0 && nativeWriteSecure(SECURE_CONNS_KEY, JSON.stringify(legacy))) {
      try {
        localStorage.removeItem(CONNS_KEY);
      } catch {
        /* ignore */
      }
    }
    return legacy;
  }
  return sanitizeConns(readJson<Conn[]>(CONNS_KEY));
}

export function saveConns(conns: Conn[]) {
  if (isNative() && nativeWriteSecure(SECURE_CONNS_KEY, JSON.stringify(conns))) {
    try {
      localStorage.removeItem(CONNS_KEY);
    } catch {
      /* ignore */
    }
    return;
  }
  writeJson(CONNS_KEY, conns);
}

export function loadActiveId(): string | null {
  return readJson<string>(ACTIVE_KEY);
}

export function saveActiveId(id: string | null) {
  writeJson(ACTIVE_KEY, id);
}

export function loadSort(): SortMode {
  const v = readJson<SortMode>(SORT_KEY);
  return v === "size" || v === "time" ? v : "name";
}

export function saveSort(mode: SortMode) {
  writeJson(SORT_KEY, mode);
}

export function loadSortOrder(mode: SortMode): SortOrder {
  const v = readJson<SortOrder>(SORT_ORDER_KEY);
  if (v === "asc" || v === "desc") return v;
  return mode === "name" ? "asc" : "desc";
}

export function saveSortOrder(order: SortOrder) {
  writeJson(SORT_ORDER_KEY, order);
}

export function loadCats(): Exclude<Category, "other">[] {
  const v = readJson<string[]>(CATS_KEY);
  if (Array.isArray(v)) {
    const filtered = v.filter((c): c is Exclude<Category, "other"> =>
      (ALL_CATS as string[]).includes(c),
    );
    if (filtered.length > 0) return filtered;
  }
  return [...ALL_CATS];
}

export function saveCats(cats: Exclude<Category, "other">[]) {
  writeJson(CATS_KEY, cats);
}

export function loadThumbs(): boolean {
  const v = readJson<boolean>(THUMBS_KEY);
  return v !== false;
}

export function saveThumbs(on: boolean) {
  writeJson(THUMBS_KEY, on);
}

export function loadViewMode(): ViewMode {
  const v = readJson<ViewMode>(VIEW_KEY);
  return v === "grid" ? "grid" : "list";
}

export function saveViewMode(mode: ViewMode) {
  writeJson(VIEW_KEY, mode);
}

export function loadTheme(): ThemeMode {
  const v = readJson<ThemeMode>(THEME_KEY);
  return v === "light" || v === "dark" ? v : "system";
}

export function saveTheme(mode: ThemeMode) {
  writeJson(THEME_KEY, mode);
}

export function applyTheme(mode: ThemeMode) {
  if (typeof document !== "undefined") {
    if (mode === "system") {
      delete document.documentElement.dataset.theme;
    } else {
      document.documentElement.dataset.theme = mode;
    }
  }
  nativeSetTheme(mode);
}

export function loadIndex(connId: string): ScanIndex | null {
  const idx = readJson<ScanIndex>(indexKey(connId));
  if (!idx || !Array.isArray(idx.files)) return null;
  // Migrate pre-aggregate caches.
  if (typeof idx.totalSize !== "number" || !idx.catStats) {
    let totalSize = 0;
    const catStats: ScanIndex["catStats"] = {};
    for (const f of idx.files) {
      totalSize += f.s;
      const cat = categoryOf(f.p);
      const st = catStats[cat] ?? (catStats[cat] = { n: 0, s: 0 });
      st.n += 1;
      st.s += f.s;
    }
    return {
      ...idx,
      fileCount: idx.files.length,
      totalSize,
      catStats,
    };
  }
  return idx;
}

export function saveIndex(connId: string, index: ScanIndex) {
  writeJson(indexKey(connId), index);
}

export function dropIndex(connId: string) {
  try {
    localStorage.removeItem(indexKey(connId));
  } catch {
    /* ignore */
  }
}

export function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `c-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/* ---------------- v4.0: Conflict Policy, Pins, Sync Rules, Media Resume ---------------- */

export type ConflictPolicy = "overwrite" | "skip" | "rename";

export interface PinnedFolder {
  id: string;
  kind: "dav" | "local";
  connId?: string;
  path: string;
  label: string;
}

export interface SyncRule {
  id: string;
  name: string;
  localDir: string;
  connId: string;
  remoteDir: string;
  direction: "local_to_cloud" | "cloud_to_local" | "both";
  lastSyncAt?: number;
}

const CONFLICT_KEY = "wdav.conflict.v1";
const PINS_KEY = "wdav.pins.v1";
const SYNC_KEY = "wdav.syncRules.v1";
const MEDIA_POS_KEY = "wdav.mediaPos.v1";

export function loadConflictPolicy(): ConflictPolicy {
  const v = readJson<ConflictPolicy>(CONFLICT_KEY);
  return v === "skip" || v === "rename" ? v : "overwrite";
}

export function saveConflictPolicy(policy: ConflictPolicy) {
  writeJson(CONFLICT_KEY, policy);
}

export function loadPinned(): PinnedFolder[] {
  const v = readJson<PinnedFolder[]>(PINS_KEY);
  return Array.isArray(v) ? v.filter((p) => p && p.id && p.label) : [];
}

export function savePinned(pins: PinnedFolder[]) {
  writeJson(PINS_KEY, pins);
}

export function loadSyncRules(): SyncRule[] {
  const v = readJson<SyncRule[]>(SYNC_KEY);
  return Array.isArray(v) ? v.filter((r) => r && r.id && r.connId) : [];
}

export function saveSyncRules(rules: SyncRule[]) {
  writeJson(SYNC_KEY, rules);
}

export function loadMediaPos(key: string): number {
  const map = readJson<Record<string, number>>(MEDIA_POS_KEY);
  if (!map || typeof map[key] !== "number") return 0;
  return map[key];
}

export function saveMediaPos(key: string, seconds: number) {
  const map = readJson<Record<string, number>>(MEDIA_POS_KEY) ?? {};
  if (seconds <= 3) {
    delete map[key];
  } else {
    map[key] = Math.floor(seconds);
    const keys = Object.keys(map);
    if (keys.length > 100) {
      for (const old of keys.slice(0, keys.length - 100)) delete map[old];
    }
  }
  writeJson(MEDIA_POS_KEY, map);
}
