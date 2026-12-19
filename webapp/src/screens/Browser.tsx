import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { davList, davOp, downloadEntry, shareEntryExternal, uploadFile } from "../api";
import {
  ActionSheet,
  Empty,
  FileDetailsDialog,
  FolderPicker,
  PromptDialog,
  SkeletonRows,
  Thumb,
  useBackHandler,
  useConfirm,
  useToast,
  useVisibleCount,
} from "../components";
import { Icon } from "../icons";
import {
  hasLocalStorage,
  hasNativeUriUpload,
  isNative,
  nativePickFiles,
  nativeReleasePickedUri,
  nativeUploadUri,
} from "../native";
import { loadSort, loadSortOrder, saveSort, saveSortOrder, type PinnedFolder, type ViewMode } from "../store";
import { transferCloudToCloud, transferCloudToLocal } from "../transfer";
import { useTransfers } from "../transferCenter";
import { CloudTransferPicker, LocalFolderPicker } from "../transferPickers";
import {
  formatBytes,
  formatDate,
  joinPath,
  parentPath,
  sortEntries,
  type Conn,
  type Entry,
  type FileRec,
  type SortMode,
  type SortOrder,
} from "../types";

export interface IndexPatch {
  added?: FileRec[];
  removed?: string[];
  removedDirs?: string[];
  movedDirs?: { from: string; to: string }[];
}

const SORT_LABEL: Record<SortMode, string> = {
  name: "按名称",
  size: "按大小",
  time: "按时间",
};

type SheetState =
  | { kind: "more" }
  | { kind: "add" }
  | { kind: "sort" }
  | { kind: "file"; entry: Entry }
  | { kind: "localChoice"; entries: Entry[] }
  | { kind: "cloudChoice"; entries: Entry[] }
  | null;

type PromptState =
  | { kind: "newFolder" }
  | { kind: "rename"; entry: Entry }
  | null;

function validateEntryName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "名称不能为空";
  if (trimmed === "." || trimmed === "..") return "不能使用 . 或 .. 作为名称";
  if (/[/\\]/.test(trimmed)) return "名称不能包含 / 或 \\";
  return null;
}

export function Browser({
  conn,
  conns,
  pins,
  initialPath,
  thumbs,
  viewMode,
  onToggleThumbs,
  onToggleViewMode,
  onTogglePin,
  onOpenDual,
  onExit,
  onPreview,
  onSearch,
  onPatchIndex,
  onPatchConnIndex,
}: {
  conn: Conn;
  conns: Conn[];
  pins: PinnedFolder[];
  initialPath: string;
  thumbs: boolean;
  viewMode: ViewMode;
  onToggleThumbs: () => void;
  onToggleViewMode: () => void;
  onTogglePin: (pin: Omit<PinnedFolder, "id">) => void;
  onOpenDual: () => void;
  onExit: () => void;
  onPreview: (items: Entry[], index: number) => void;
  onSearch: () => void;
  onPatchIndex: (patch: IndexPatch) => void;
  onPatchConnIndex: (connId: string, patch: IndexPatch) => void;
}) {
  const [path, setPath] = useState(initialPath);
  const [navStack, setNavStack] = useState<string[]>([initialPath]);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState("");
  const [sort, setSort] = useState<SortMode>(loadSort);
  const [sortOrder, setSortOrder] = useState<SortOrder>(() => loadSortOrder(loadSort()));
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [sheet, setSheet] = useState<SheetState>(null);
  const [detailsEntry, setDetailsEntry] = useState<Entry | null>(null);
  const [prompt, setPrompt] = useState<PromptState>(null);
  const [picker, setPicker] = useState<{ mode: "MOVE" | "COPY"; paths: string[] } | null>(null);
  const [localPicker, setLocalPicker] = useState<{ move: boolean; entries: Entry[] } | null>(null);
  const [cloudPicker, setCloudPicker] = useState<{ move: boolean; entries: Entry[] } | null>(null);
  const [uploading, setUploading] = useState<{ name: string; pct: number; idx: number; total: number } | null>(null);
  const [pullDist, setPullDist] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const crumbsRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pullStartYRef = useRef<number | null>(null);
  const loadSeqRef = useRef(0);
  const longPressTimer = useRef<number>(0);
  const longPressFired = useRef(false);
  const toast = useToast();
  const confirm = useConfirm();
  const { enqueue, openCenter } = useTransfers();

  useEffect(() => {
    mountedRef.current = true;
    document.body.style.overflow = "hidden";
    return () => {
      mountedRef.current = false;
      document.body.style.overflow = "";
    };
  }, []);

  // Auto-scroll breadcrumbs to the rightmost (current) folder.
  useEffect(() => {
    const el = crumbsRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [path]);

  const load = useCallback(
    async (p: string, silent = false) => {
      const seq = ++loadSeqRef.current;
      if (!silent) setEntries(null);
      else setRefreshing(true);
      setError("");
      try {
        const r = await davList(conn, p);
        if (loadSeqRef.current !== seq) return;
        setEntries(r.entries);
      } catch (e) {
        if (loadSeqRef.current !== seq) return;
        setError((e as Error).message);
        if (!silent) setEntries([]);
      } finally {
        if (loadSeqRef.current === seq) setRefreshing(false);
      }
    },
    [conn],
  );

  useEffect(() => {
    void load(path);
  }, [path, load]);

  const sorted = useMemo(
    () => sortEntries(entries ?? [], sort, sortOrder),
    [entries, sort, sortOrder],
  );

  const previewableFiles = useMemo(
    () => sorted.filter((e) => !e.dir),
    [sorted],
  );

  const { visibleCount, hasMore, sentinelRef, loadMore } = useVisibleCount(
    sorted.length,
    `${conn.id}|${path}|${sort}|${sortOrder}`,
    80,
  );
  const visibleEntries = useMemo(
    () => sorted.slice(0, visibleCount),
    [sorted, visibleCount],
  );

  const navigate = (p: string) => {
    if (p === path) return;
    setSelected(null);
    setPath(p);
    setNavStack((s) => [...s, p]);
  };

  const back = useCallback(() => {
    if (selected) {
      setSelected(null);
      return;
    }
    if (navStack.length > 1) {
      const next = navStack.slice(0, -1);
      setNavStack(next);
      setPath(next[next.length - 1]);
    } else {
      onExit();
    }
  }, [selected, navStack, onExit]);

  useBackHandler(back, true);

  const entryByPath = useMemo(() => {
    const map = new Map<string, Entry>();
    for (const e of entries ?? []) map.set(e.path, e);
    return map;
  }, [entries]);

  const toggleSelect = (p: string) => {
    setSelected((prev) => {
      const next = new Set(prev ?? []);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  const startLongPress = (p: string) => {
    longPressFired.current = false;
    window.clearTimeout(longPressTimer.current);
    longPressTimer.current = window.setTimeout(() => {
      longPressFired.current = true;
      setSelected((prev) => new Set(prev ?? []).add(p));
    }, 480);
  };

  const cancelLongPress = () => window.clearTimeout(longPressTimer.current);

  const openPreview = (entry: Entry) => {
    const idx = previewableFiles.findIndex((f) => f.path === entry.path);
    if (idx !== -1) onPreview(previewableFiles, idx);
    else onPreview([entry], 0);
  };

  const rowClick = (e: Entry) => {
    if (longPressFired.current) {
      longPressFired.current = false;
      return;
    }
    if (selected) {
      toggleSelect(e.path);
      return;
    }
    if (e.dir) navigate(e.path);
    else openPreview(e);
  };

  const download = async (entry: Entry) => {
    try {
      await downloadEntry(conn, entry);
      if (isNative()) toast("已开始下载，可在通知栏查看进度", "ok");
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };

  const share = async (entry: Entry) => {
    try {
      await shareEntryExternal(conn, entry);
      toast("正在准备分享…", "info");
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };

  const doDelete = async (paths: string[]) => {
    const ok = await confirm({
      title: `删除 ${paths.length} 个项目?`,
      body: "删除后无法恢复,请谨慎操作。",
      okText: "删除",
      danger: true,
    });
    if (!ok) return;
    const removed: string[] = [];
    const removedDirs: string[] = [];
    try {
      for (const p of paths) {
        const entry = entryByPath.get(p);
        await davOp(conn, "DELETE", p, undefined, entry?.dir);
        if (entry?.dir) removedDirs.push(p);
        else removed.push(p);
      }
      onPatchIndex({ removed, removedDirs });
      toast(`已删除 ${paths.length} 个项目`, "ok");
      setSelected(null);
      void load(path);
    } catch (e) {
      if (removed.length || removedDirs.length) {
        onPatchIndex({ removed, removedDirs });
      }
      toast((e as Error).message, "err");
      void load(path);
    }
  };

  const doTransfer = async (mode: "MOVE" | "COPY", paths: string[], destDir: string) => {
    setPicker(null);
    const added: FileRec[] = [];
    const removed: string[] = [];
    const movedDirs: { from: string; to: string }[] = [];
    try {
      for (const p of paths) {
        if (mode === "MOVE" && (destDir === p || destDir.startsWith(`${p}/`))) {
          toast("不能移动到自身或其子文件夹", "err");
          return;
        }
        const name = p.split("/").pop() ?? p;
        const dest = joinPath(destDir, name);
        if (dest === p) continue;
        const entry = entryByPath.get(p);
        await davOp(conn, mode, p, dest, entry?.dir);
        if (entry) {
          if (entry.dir) {
            if (mode === "MOVE") movedDirs.push({ from: p, to: dest });
          } else {
            added.push({ p: dest, s: entry.size, m: entry.mtime });
            if (mode === "MOVE") removed.push(p);
          }
        }
      }
      onPatchIndex({ added, removed, movedDirs });
      toast(mode === "MOVE" ? "移动完成" : "复制完成", "ok");
      setSelected(null);
      void load(path);
    } catch (e) {
      if (added.length || removed.length || movedDirs.length) {
        onPatchIndex({ added, removed, movedDirs });
      }
      toast((e as Error).message, "err");
      void load(path);
    }
  };

  const doTransferToLocal = (localDestDir: string, items: Entry[], move: boolean) => {
    setLocalPicker(null);
    setSelected(null);
    const verb = move ? "移动" : "保存";
    const curPath = path;
    enqueue(`${verb} ${items.length} 项到本机`, async (onProgress, signal, conflict) => {
      const res = await transferCloudToLocal({
        entries: items,
        conn,
        localDestDir,
        move,
        conflict,
        onProgress,
        signal,
      });
      if (res.removed.length || res.removedDirs.length) {
        onPatchIndex({ removed: res.removed, removedDirs: res.removedDirs });
      }
      if (move && mountedRef.current) void load(curPath, true);
      const desc =
        res.fileCount > 0 ? `${res.fileCount} 个文件` : `${res.dirCount} 个文件夹`;
      return `已${verb} ${desc}到本机/${localDestDir || ""}${res.skippedCount ? `（跳过 ${res.skippedCount}）` : ""}`;
    });
  };

  const doTransferToOtherCloud = (targetConn: Conn, remoteDestDir: string, items: Entry[], move: boolean) => {
    setCloudPicker(null);
    setSelected(null);
    const verb = move ? "移动" : "复制";
    const curPath = path;
    enqueue(`跨盘${verb} ${items.length} 项到 ${targetConn.name}`, async (onProgress, signal, conflict) => {
      const res = await transferCloudToCloud({
        entries: items,
        srcConn: conn,
        dstConn: targetConn,
        remoteDestDir,
        move,
        conflict,
        onProgress,
        signal,
      });
      if (res.added.length) onPatchConnIndex(targetConn.id, { added: res.added });
      if (res.removed.length || res.removedDirs.length) {
        onPatchIndex({ removed: res.removed, removedDirs: res.removedDirs });
      }
      if (move && mountedRef.current) void load(curPath, true);
      const desc =
        res.fileCount > 0 ? `${res.fileCount} 个文件` : `${res.dirCount} 个文件夹`;
      return `已跨盘${verb} ${desc}到「${targetConn.name}」${res.skippedCount ? `（跳过 ${res.skippedCount}）` : ""}`;
    });
  };

  const doRename = async (entry: Entry, name: string) => {
    const err = validateEntryName(name);
    if (err) {
      toast(err, "err");
      return;
    }
    setPrompt(null);
    const dest = joinPath(parentPath(entry.path), name.trim());
    if (dest === entry.path) return;
    try {
      await davOp(conn, "MOVE", entry.path, dest, entry.dir);
      if (entry.dir) {
        onPatchIndex({ movedDirs: [{ from: entry.path, to: dest }] });
      } else {
        onPatchIndex({
          added: [{ p: dest, s: entry.size, m: entry.mtime }],
          removed: [entry.path],
        });
      }
      toast("已重命名", "ok");
      void load(path);
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };

  const doNewFolder = async (name: string) => {
    const err = validateEntryName(name);
    if (err) {
      toast(err, "err");
      return;
    }
    setPrompt(null);
    try {
      await davOp(conn, "MKCOL", joinPath(path, name.trim()), undefined, true);
      toast("已创建文件夹", "ok");
      void load(path);
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };

  const doUpload = async (files: FileList) => {
    const list = Array.from(files);
    const added: FileRec[] = [];
    const ctrl = new AbortController();
    uploadAbortRef.current = ctrl;
    try {
      for (let i = 0; i < list.length; i += 1) {
        const file = list[i];
        if (ctrl.signal.aborted) throw new Error("上传已取消");
        setUploading({ name: file.name, pct: 0, idx: i + 1, total: list.length });
        const dest = joinPath(path, file.name);
        await uploadFile(
          conn,
          dest,
          file,
          (pct) => setUploading({ name: file.name, pct, idx: i + 1, total: list.length }),
          ctrl.signal,
        );
        added.push({ p: dest, s: file.size, m: Date.now() });
      }
      onPatchIndex({ added });
      toast(`已上传 ${added.length} 个文件`, "ok");
      void load(path);
    } catch (e) {
      toast((e as Error).message, ctrl.signal.aborted ? "info" : "err");
      if (added.length) onPatchIndex({ added });
      void load(path);
    } finally {
      uploadAbortRef.current = null;
      setUploading(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const triggerUpload = async () => {
    if (!hasNativeUriUpload()) {
      fileInputRef.current?.click();
      return;
    }
    let picked: Awaited<ReturnType<typeof nativePickFiles>> = [];
    try {
      picked = await nativePickFiles();
    } catch (e) {
      toast((e as Error).message, "err");
      return;
    }
    if (picked.length === 0) return;
    const added: FileRec[] = [];
    const ctrl = new AbortController();
    uploadAbortRef.current = ctrl;
    let startedIdx = 0;
    try {
      for (let i = 0; i < picked.length; i += 1) {
        startedIdx = i;
        const item = picked[i];
        if (ctrl.signal.aborted) throw new Error("上传已取消");
        setUploading({ name: item.name, pct: 0, idx: i + 1, total: picked.length });
        const dest = joinPath(path, item.name);
        await nativeUploadUri(
          conn,
          dest,
          item,
          (pct) => setUploading({ name: item.name, pct, idx: i + 1, total: picked.length }),
          ctrl.signal,
        );
        added.push({ p: dest, s: item.size, m: Date.now() });
      }
      onPatchIndex({ added });
      toast(`已上传 ${added.length} 个文件`, "ok");
      void load(path);
    } catch (e) {
      for (let j = startedIdx; j < picked.length; j += 1) {
        nativeReleasePickedUri(picked[j].uriId);
      }
      toast((e as Error).message, ctrl.signal.aborted ? "info" : "err");
      if (added.length) onPatchIndex({ added });
      void load(path);
    } finally {
      uploadAbortRef.current = null;
      setUploading(null);
    }
  };

  const onBodyTouchStart = (e: React.TouchEvent) => {
    if (refreshing || e.touches.length !== 1) return;
    if ((bodyRef.current?.scrollTop ?? 0) <= 0) {
      pullStartYRef.current = e.touches[0].clientY;
    } else {
      pullStartYRef.current = null;
    }
  };

  const onBodyTouchMove = (e: React.TouchEvent) => {
    if (pullStartYRef.current === null || refreshing) return;
    const dy = e.touches[0].clientY - pullStartYRef.current;
    if (dy > 8 && (bodyRef.current?.scrollTop ?? 0) <= 0) {
      setPullDist(Math.min(72, Math.round(dy * 0.48)));
    } else if (dy < 0) {
      pullStartYRef.current = null;
      setPullDist(0);
    }
  };

  const onBodyTouchEnd = () => {
    if (pullDist >= 52 && !refreshing) {
      void load(path, true);
    }
    pullStartYRef.current = null;
    setPullDist(0);
  };

  const crumbs = path ? path.split("/") : [];
  const title = path ? (path.split("/").pop() ?? conn.name) : conn.name;
  const selCount = selected?.size ?? 0;
  const otherConns = useMemo(() => conns.filter((c) => c.id !== conn.id), [conns, conn.id]);
  const isPinned = pins.some((p) => p.kind === "dav" && p.connId === conn.id && p.path === path);
  const toggleCurrentPin = () =>
    onTogglePin({
      kind: "dav",
      connId: conn.id,
      path,
      label: path ? `${conn.name}/${path.split("/").pop()}` : conn.name,
    });

  return (
    <div className="browser">
      <header className={`md-top-bar compact${selected ? " contextual" : ""}`}>
        <button className="icon-btn" aria-label="返回" onClick={back}>
          <Icon name={selected ? "close" : "back"} size={22} />
        </button>
        <div className="md-top-title">
          {selected ? `已选 ${selCount} 项` : title}
        </div>
        {!selected && (
          <div className="header-actions">
            <button
              className="icon-btn"
              aria-label={isPinned ? "取消收藏此目录" : "收藏此目录"}
              style={isPinned ? { color: "var(--md-primary)" } : undefined}
              onClick={toggleCurrentPin}
            >
              <Icon name="pin" size={20} />
            </button>
            <button className="icon-btn" aria-label="搜索" onClick={onSearch}>
              <Icon name="search" size={21} />
            </button>
            <button
              className="icon-btn"
              aria-label={viewMode === "grid" ? "切换列表视图" : "切换网格视图"}
              onClick={onToggleViewMode}
            >
              <Icon name={viewMode === "grid" ? "list" : "grid"} size={21} />
            </button>
            <button className="icon-btn" aria-label="多选" onClick={() => setSelected(new Set())}>
              <Icon name="select-all" size={21} />
            </button>
            <button className="icon-btn" aria-label="更多" onClick={() => setSheet({ kind: "more" })}>
              <Icon name="more" size={21} />
            </button>
          </div>
        )}
        {selected && (
          <button
            className="icon-btn"
            aria-label="全选"
            onClick={() =>
              setSelected(
                selCount === sorted.length
                  ? new Set()
                  : new Set(sorted.map((e) => e.path)),
              )
            }
          >
            <Icon name="select-all" size={21} />
          </button>
        )}
      </header>

      <div className="crumbs" ref={crumbsRef}>
        <button
          className={`crumb${path === "" ? " current" : ""}`}
          onClick={() => navigate("")}
        >
          根目录
        </button>
        {crumbs.map((seg, i) => (
          <button
            key={i}
            className={`crumb${i === crumbs.length - 1 ? " current" : ""}`}
            onClick={() => navigate(crumbs.slice(0, i + 1).join("/"))}
          >
            {seg}
          </button>
        ))}
      </div>

      <div
        className="browser-body"
        ref={bodyRef}
        onTouchStart={onBodyTouchStart}
        onTouchMove={onBodyTouchMove}
        onTouchEnd={onBodyTouchEnd}
      >
        {(pullDist > 0 || refreshing) && (
          <div
            className="ptr-indicator"
            style={{
              height: refreshing ? 42 : pullDist,
              opacity: refreshing ? 1 : Math.min(1, pullDist / 48),
            }}
          >
            {refreshing ? (
              <>
                <span className="spinner" />
                正在刷新…
              </>
            ) : pullDist >= 52 ? (
              "松开刷新"
            ) : (
              "下拉刷新"
            )}
          </div>
        )}
        <div className="list-meta">
          <span>{entries ? `${entries.length} 项` : "加载中…"}</span>
          <button onClick={() => setSheet({ kind: "sort" })}>
            <Icon name={sortOrder === "asc" ? "arrow-up" : "arrow-down"} size={15} />
            {SORT_LABEL[sort]}
          </button>
        </div>

        {entries === null && <SkeletonRows n={7} />}

        {entries !== null && error && (
          <Empty icon="alert" title="加载失败" sub={error} action={{ label: "重试", onClick: () => void load(path) }} />
        )}

        {entries !== null && !error && sorted.length === 0 && (
          <Empty
            title="空文件夹"
            sub="点击右下角「+」按钮，上传文件或新建文件夹"
          />
        )}

        {entries !== null && !error && sorted.length > 0 && (
          <>
            {viewMode === "grid" ? (
              <div className="file-grid">
                {visibleEntries.map((e) => {
                  const isSel = selected?.has(e.path) ?? false;
                  return (
                    <div
                      key={e.path}
                      role="button"
                      tabIndex={0}
                      className={`grid-card${isSel ? " selected" : ""}`}
                      onClick={() => rowClick(e)}
                      onKeyDown={(ev) => {
                        if (ev.key === "Enter" || ev.key === " ") {
                          ev.preventDefault();
                          rowClick(e);
                        }
                      }}
                      onPointerDown={() => startLongPress(e.path)}
                      onPointerUp={cancelLongPress}
                      onPointerLeave={cancelLongPress}
                      onPointerMove={cancelLongPress}
                      onContextMenu={(ev) => ev.preventDefault()}
                    >
                      <div className="grid-media">
                        <Thumb conn={conn} entry={e} size={46} enabled={thumbs} fill />
                        {selected && (
                          <span className={`check grid-check${isSel ? " on" : ""}`}>
                            {isSel && <Icon name="check" size={14} strokeWidth={3} />}
                          </span>
                        )}
                      </div>
                      <div className="grid-foot">
                        <span className="grid-meta">
                          <span className="grid-title">{e.name}</span>
                          <span className="grid-sub">
                            {e.dir ? formatDate(e.mtime) || "文件夹" : formatBytes(e.size)}
                          </span>
                        </span>
                        {!selected && (
                          <button
                            type="button"
                            className="row-more-btn"
                            aria-label="更多操作"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setSheet({ kind: "file", entry: e });
                            }}
                            onPointerDown={(ev) => ev.stopPropagation()}
                          >
                            <Icon name="more" size={18} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="list-card">
                {visibleEntries.map((e) => {
                  const isSel = selected?.has(e.path) ?? false;
                  return (
                    <div
                      key={e.path}
                      role="button"
                      tabIndex={0}
                      className={`row${isSel ? " selected" : ""}`}
                      onClick={() => rowClick(e)}
                      onKeyDown={(ev) => {
                        if (ev.key === "Enter" || ev.key === " ") {
                          ev.preventDefault();
                          rowClick(e);
                        }
                      }}
                      onPointerDown={() => startLongPress(e.path)}
                      onPointerUp={cancelLongPress}
                      onPointerLeave={cancelLongPress}
                      onPointerMove={cancelLongPress}
                      onContextMenu={(ev) => ev.preventDefault()}
                    >
                      {selected && (
                        <span className={`check${isSel ? " on" : ""}`}>
                          {isSel && <Icon name="check" size={14} strokeWidth={3} />}
                        </span>
                      )}
                      <Thumb conn={conn} entry={e} size={42} enabled={thumbs} />
                      <span className="row-main">
                        <span className="row-title">{e.name}</span>
                        <span className="row-sub">
                          {e.dir
                            ? formatDate(e.mtime) || "文件夹"
                            : `${formatBytes(e.size)}${e.mtime ? ` · ${formatDate(e.mtime)}` : ""}`}
                        </span>
                      </span>
                      {!selected && (
                        <button
                          type="button"
                          className="row-more-btn"
                          aria-label="更多操作"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setSheet({ kind: "file", entry: e });
                          }}
                          onPointerDown={(ev) => ev.stopPropagation()}
                        >
                          <Icon name="more" size={19} />
                        </button>
                      )}
                      {selected && e.dir && (
                        <Icon name="chevron-right" size={18} className="row-chevron" />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {hasMore && (
              <div ref={sentinelRef} className="scanning-note" style={{ padding: 18 }}>
                <button className="btn tonal" style={{ height: 36, padding: "0 18px", fontSize: 13 }} onClick={loadMore}>
                  已显示 {visibleCount} / {sorted.length} · 加载更多
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {!selected && (
        <button className="fab" aria-label="上传或新建" onClick={() => setSheet({ kind: "add" })}>
          <Icon name="plus" size={24} strokeWidth={2.2} />
        </button>
      )}

      {selected && (
        <div className="sel-bar">
          {hasLocalStorage() && (
            <button
              className="sel-action"
              onClick={() => {
                if (!selCount) return;
                const items = [...selected]
                  .map((p) => entryByPath.get(p))
                  .filter((e): e is Entry => Boolean(e));
                setSheet({ kind: "localChoice", entries: items });
              }}
              style={selCount ? { color: "var(--md-primary)" } : { opacity: 0.4 }}
            >
              <Icon name="phone" size={21} />
              传到本机
            </button>
          )}
          {otherConns.length > 0 && (
            <button
              className="sel-action"
              onClick={() => {
                if (!selCount) return;
                const items = [...selected]
                  .map((p) => entryByPath.get(p))
                  .filter((e): e is Entry => Boolean(e));
                setSheet({ kind: "cloudChoice", entries: items });
              }}
              style={selCount ? { color: "var(--md-primary)" } : { opacity: 0.4 }}
            >
              <Icon name="cloud" size={21} />
              跨盘传输
            </button>
          )}
          <button
            className="sel-action"
            onClick={() => selCount && setPicker({ mode: "MOVE", paths: [...selected] })}
            style={selCount ? undefined : { opacity: 0.4 }}
          >
            <Icon name="move" size={21} />
            移动
          </button>
          <button
            className="sel-action"
            onClick={() => selCount && setPicker({ mode: "COPY", paths: [...selected] })}
            style={selCount ? undefined : { opacity: 0.4 }}
          >
            <Icon name="copy" size={21} />
            复制
          </button>
          <button
            className="sel-action danger"
            onClick={() => selCount && void doDelete([...selected])}
            style={selCount ? undefined : { opacity: 0.4 }}
          >
            <Icon name="trash" size={21} />
            删除
          </button>
        </div>
      )}

      {uploading && (
        <div className="upload-card">
          <div className="upload-head">
            <Icon name="upload" size={18} style={{ color: "var(--md-primary)" }} />
            <span className="name">
              {uploading.total > 1 ? `(${uploading.idx}/${uploading.total}) ` : ""}
              {uploading.name}
            </span>
            <span className="pct">{uploading.pct}%</span>
            <button
              type="button"
              className="upload-cancel"
              aria-label="取消上传"
              onClick={() => uploadAbortRef.current?.abort()}
            >
              取消
            </button>
          </div>
          <div className="md-progress" style={{ marginTop: 0 }}>
            <i style={{ width: `${uploading.pct}%` }} />
          </div>
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files?.length) void doUpload(e.target.files);
        }}
      />

      {sheet?.kind === "add" && (
        <ActionSheet
          title="新建或上传"
          onClose={() => setSheet(null)}
          items={[
            { icon: "upload", label: "上传文件", onClick: () => { setSheet(null); void triggerUpload(); } },
            { icon: "plus", label: "新建文件夹", onClick: () => { setSheet(null); setPrompt({ kind: "newFolder" }); } },
          ]}
        />
      )}

      {sheet?.kind === "more" && (
        <ActionSheet
          title="目录选项"
          onClose={() => setSheet(null)}
          items={[
            { icon: "plus", label: "新建文件夹", onClick: () => { setSheet(null); setPrompt({ kind: "newFolder" }); } },
            { icon: "upload", label: "上传文件", onClick: () => { setSheet(null); void triggerUpload(); } },
            {
              icon: "pin",
              label: isPinned ? "取消收藏此目录" : "收藏此目录到首页",
              onClick: () => {
                setSheet(null);
                toggleCurrentPin();
              },
            },
            {
              icon: "columns",
              label: "双窗分栏管理",
              onClick: () => {
                setSheet(null);
                onOpenDual();
              },
            },
            {
              icon: "queue",
              label: "传输中心",
              onClick: () => {
                setSheet(null);
                openCenter();
              },
            },
            {
              icon: "sort",
              label: "排序方式",
              end: (
                <>
                  {SORT_LABEL[sort]} {sortOrder === "asc" ? "↑" : "↓"} <Icon name="chevron-right" size={15} />
                </>
              ),
              onClick: () => setSheet({ kind: "sort" }),
            },
            { icon: "select-all", label: "多选", onClick: () => { setSheet(null); setSelected(new Set()); } },
            {
              icon: "image",
              label: "图片视频预览图",
              end: (
                <span className={`switch${thumbs ? " on" : ""}`} style={{ pointerEvents: "none" }}>
                  <i />
                </span>
              ),
              onClick: onToggleThumbs,
            },
            { icon: "refresh", label: "刷新", onClick: () => { setSheet(null); void load(path); } },
          ]}
        />
      )}

      {sheet?.kind === "sort" && (
        <ActionSheet
          title="排序方式"
          sub="再次点击当前排序项可切换升序 / 降序"
          onClose={() => setSheet(null)}
          items={(Object.keys(SORT_LABEL) as SortMode[]).map((mode) => ({
            icon: mode === "name" ? "file" : mode === "size" ? "sort" : "clock",
            label: SORT_LABEL[mode],
            end:
              sort === mode ? (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--md-primary)", fontWeight: 600 }}>
                  {sortOrder === "asc" ? "升序" : "降序"}
                  <Icon name={sortOrder === "asc" ? "arrow-up" : "arrow-down"} size={16} />
                </span>
              ) : undefined,
            onClick: () => {
              if (sort === mode) {
                const nextOrder: SortOrder = sortOrder === "asc" ? "desc" : "asc";
                setSortOrder(nextOrder);
                saveSortOrder(nextOrder);
              } else {
                const defaultOrder: SortOrder = mode === "name" ? "asc" : "desc";
                setSort(mode);
                saveSort(mode);
                setSortOrder(defaultOrder);
                saveSortOrder(defaultOrder);
              }
              setSheet(null);
            },
          }))}
        />
      )}

      {sheet?.kind === "localChoice" && (
        <ActionSheet
          title={`传输 ${sheet.entries.length} 个项目到本机`}
          sub="任务将在后台传输中心队列执行，不阻塞当前浏览"
          onClose={() => setSheet(null)}
          items={[
            {
              icon: "download",
              label: "保存到本机（保留云端文件）",
              onClick: () => {
                const items = sheet.entries;
                setSheet(null);
                setLocalPicker({ move: false, entries: items });
              },
            },
            {
              icon: "phone",
              label: "移动到本机（传输成功后删除云端源文件）",
              onClick: () => {
                const items = sheet.entries;
                setSheet(null);
                setLocalPicker({ move: true, entries: items });
              },
            },
          ]}
        />
      )}

      {sheet?.kind === "cloudChoice" && (
        <ActionSheet
          title={`跨盘传输 ${sheet.entries.length} 个项目`}
          sub="流式直传到其他 WebDAV 网盘，不占用手机存储空间"
          onClose={() => setSheet(null)}
          items={[
            {
              icon: "copy",
              label: "复制到其他网盘（保留源文件）",
              onClick: () => {
                const items = sheet.entries;
                setSheet(null);
                setCloudPicker({ move: false, entries: items });
              },
            },
            {
              icon: "move",
              label: "移动到其他网盘（传输成功后删除源文件）",
              onClick: () => {
                const items = sheet.entries;
                setSheet(null);
                setCloudPicker({ move: true, entries: items });
              },
            },
          ]}
        />
      )}

      {sheet?.kind === "file" && (
        <ActionSheet
          title={sheet.entry.name}
          sub={
            sheet.entry.dir
              ? formatDate(sheet.entry.mtime) || "文件夹"
              : `${formatBytes(sheet.entry.size)}${sheet.entry.mtime ? ` · ${formatDate(sheet.entry.mtime)}` : ""}`
          }
          onClose={() => setSheet(null)}
          items={[
            ...(!sheet.entry.dir
              ? [
                  { icon: "eye", label: "预览", onClick: () => { const e = sheet.entry; setSheet(null); openPreview(e); } },
                  { icon: "download", label: "下载到下载目录", onClick: () => { const e = sheet.entry; setSheet(null); void download(e); } },
                  ...(isNative()
                    ? [{ icon: "share", label: "分享", onClick: () => { const e = sheet.entry; setSheet(null); void share(e); } }]
                    : []),
                ]
              : [
                  { icon: "folder", label: "打开", onClick: () => { const e = sheet.entry; setSheet(null); navigate(e.path); } },
                ]),
            ...(hasLocalStorage()
              ? [
                  {
                    icon: "phone",
                    label: "保存到本机指定文件夹…",
                    onClick: () => {
                      const e = sheet.entry;
                      setSheet(null);
                      setLocalPicker({ move: false, entries: [e] });
                    },
                  },
                  {
                    icon: "move",
                    label: "移动到本机…",
                    onClick: () => {
                      const e = sheet.entry;
                      setSheet(null);
                      setLocalPicker({ move: true, entries: [e] });
                    },
                  },
                ]
              : []),
            ...(otherConns.length > 0
              ? [
                  {
                    icon: "cloud",
                    label: "跨盘传到其他网盘…",
                    onClick: () => {
                      const e = sheet.entry;
                      setSheet(null);
                      setSheet({ kind: "cloudChoice", entries: [e] });
                    },
                  },
                ]
              : []),
            { icon: "pencil", label: "重命名", onClick: () => { const e = sheet.entry; setSheet(null); setPrompt({ kind: "rename", entry: e }); } },
            { icon: "move", label: "移动到当前网盘其他目录…", onClick: () => { const e = sheet.entry; setSheet(null); setPicker({ mode: "MOVE", paths: [e.path] }); } },
            { icon: "copy", label: "复制到当前网盘其他目录…", onClick: () => { const e = sheet.entry; setSheet(null); setPicker({ mode: "COPY", paths: [e.path] }); } },
            { icon: "info", label: "文件详情", onClick: () => { const e = sheet.entry; setSheet(null); setDetailsEntry(e); } },
            { icon: "trash", label: "删除", danger: true, onClick: () => { const e = sheet.entry; setSheet(null); void doDelete([e.path]); } },
          ]}
        />
      )}

      {detailsEntry && (
        <FileDetailsDialog entry={detailsEntry} onClose={() => setDetailsEntry(null)} />
      )}

      {prompt?.kind === "newFolder" && (
        <PromptDialog
          title="新建文件夹"
          placeholder="文件夹名称"
          okText="创建"
          onSubmit={(v) => void doNewFolder(v)}
          onClose={() => setPrompt(null)}
        />
      )}

      {prompt?.kind === "rename" && (
        <PromptDialog
          title="重命名"
          initial={prompt.entry.name}
          okText="保存"
          onSubmit={(v) => void doRename(prompt.entry, v)}
          onClose={() => setPrompt(null)}
        />
      )}

      {picker && (
        <FolderPicker
          conn={conn}
          title={picker.mode === "MOVE" ? "移动到…" : "复制到…"}
          exclude={picker.paths}
          onPick={(dest) => void doTransfer(picker.mode, picker.paths, dest)}
          onClose={() => setPicker(null)}
        />
      )}

      {localPicker && (
        <LocalFolderPicker
          title={localPicker.move ? "移动到本机…" : "保存到本机…"}
          confirmLabel={localPicker.move ? "移动到此本机文件夹" : "保存到此本机文件夹"}
          onPick={(dest) => doTransferToLocal(dest, localPicker.entries, localPicker.move)}
          onClose={() => setLocalPicker(null)}
        />
      )}

      {cloudPicker && (
        <CloudTransferPicker
          title={cloudPicker.move ? "跨盘移动到其他网盘…" : "跨盘复制到其他网盘…"}
          conns={otherConns}
          initialConnId={otherConns[0]?.id ?? null}
          confirmLabel={cloudPicker.move ? "移动到此网盘文件夹" : "复制到此网盘文件夹"}
          onPick={(targetConn, dest) =>
            doTransferToOtherCloud(targetConn, dest, cloudPicker.entries, cloudPicker.move)
          }
          onClose={() => setCloudPicker(null)}
        />
      )}
    </div>
  );
}
