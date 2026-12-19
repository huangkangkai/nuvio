import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActionSheet,
  Empty,
  FileDetailsDialog,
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
  hasNativeZip,
  nativeLocalList,
  nativeLocalOp,
  nativeLocalOpenFile,
  nativeLocalShareFile,
  nativeLocalStatus,
  nativeRequestLocalPermission,
  nativeZipCreateLocal,
  nativeZipExtractLocal,
  subscribeNativeResume,
} from "../native";
import { loadSort, loadSortOrder, saveSort, saveSortOrder, type PinnedFolder, type ViewMode } from "../store";
import { transferLocalToCloud } from "../transfer";
import { useTransfers } from "../transferCenter";
import { CloudTransferPicker, LocalFolderPicker } from "../transferPickers";
import {
  extOf,
  formatBytes,
  formatDate,
  joinPath,
  parentPath,
  sortEntries,
  type Conn,
  type Entry,
  type SortMode,
  type SortOrder,
} from "../types";
import type { IndexPatch } from "./Browser";

const SORT_LABEL: Record<SortMode, string> = {
  name: "按名称",
  size: "按大小",
  time: "按时间",
};

const QUICK_DIRS: { dir: string; label: string }[] = [
  { dir: "Download", label: "下载" },
  { dir: "DCIM", label: "相册" },
  { dir: "Pictures", label: "图片" },
  { dir: "Documents", label: "文档" },
  { dir: "Movies", label: "视频" },
  { dir: "Music", label: "音乐" },
];

type SheetState =
  | { kind: "more" }
  | { kind: "sort" }
  | { kind: "file"; entry: Entry }
  | { kind: "cloudChoice"; entries: Entry[] }
  | null;

type PromptState =
  | { kind: "newFolder" }
  | { kind: "rename"; entry: Entry }
  | { kind: "zip"; paths: string[]; defaultName: string }
  | null;

function validateEntryName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "名称不能为空";
  if (trimmed === "." || trimmed === "..") return "不能使用 . 或 .. 作为名称";
  if (/[/\\]/.test(trimmed)) return "名称不能包含 / 或 \\";
  return null;
}

export function LocalBrowser({
  conns,
  activeConnId,
  pins,
  initialPath = "",
  thumbs,
  viewMode,
  onToggleThumbs,
  onToggleViewMode,
  onTogglePin,
  onOpenDual,
  onExit,
  onPreview,
  onAddConn,
  onPatchConnIndex,
}: {
  conns: Conn[];
  activeConnId: string | null;
  pins: PinnedFolder[];
  initialPath?: string;
  thumbs: boolean;
  viewMode: ViewMode;
  onToggleThumbs: () => void;
  onToggleViewMode: () => void;
  onTogglePin: (pin: Omit<PinnedFolder, "id">) => void;
  onOpenDual: () => void;
  onExit: () => void;
  onPreview: (items: Entry[], index: number) => void;
  onAddConn: () => void;
  onPatchConnIndex: (connId: string, patch: IndexPatch) => void;
}) {
  const [status, setStatus] = useState(nativeLocalStatus);
  const [path, setPath] = useState(initialPath);
  const [navStack, setNavStack] = useState<string[]>([initialPath]);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [sort, setSort] = useState<SortMode>(loadSort);
  const [sortOrder, setSortOrder] = useState<SortOrder>(() => loadSortOrder(loadSort()));
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [sheet, setSheet] = useState<SheetState>(null);
  const [detailsEntry, setDetailsEntry] = useState<Entry | null>(null);
  const [prompt, setPrompt] = useState<PromptState>(null);
  const [localPicker, setLocalPicker] = useState<{ mode: "MOVE" | "COPY"; paths: string[] } | null>(null);
  const [cloudPicker, setCloudPicker] = useState<{ move: boolean; entries: Entry[] } | null>(null);
  const [pullDist, setPullDist] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const mountedRef = useRef(true);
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

  useEffect(() => {
    const el = crumbsRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [path]);

  const load = useCallback(
    async (p: string, silent = false) => {
      const st = nativeLocalStatus();
      setStatus(st);
      if (!st.granted) {
        setEntries([]);
        setError("");
        return;
      }
      const seq = ++loadSeqRef.current;
      if (!silent) setEntries(null);
      else setRefreshing(true);
      setError("");
      try {
        const list = await nativeLocalList(p, showHidden);
        if (loadSeqRef.current !== seq) return;
        setEntries(list);
      } catch (e) {
        if (loadSeqRef.current !== seq) return;
        setError((e as Error).message);
        if (!silent) setEntries([]);
      } finally {
        if (loadSeqRef.current === seq) setRefreshing(false);
      }
    },
    [showHidden],
  );

  useEffect(() => {
    void load(path);
  }, [path, load]);

  // Re-check storage permission immediately when user returns from Android Settings.
  useEffect(() => {
    return subscribeNativeResume(() => {
      const next = nativeLocalStatus();
      setStatus(next);
      if (next.granted) void load(path, true);
    });
  }, [load, path]);

  const sorted = useMemo(
    () => sortEntries(entries ?? [], sort, sortOrder),
    [entries, sort, sortOrder],
  );

  const previewableFiles = useMemo(() => sorted.filter((e) => !e.dir), [sorted]);

  const { visibleCount, hasMore, sentinelRef, loadMore } = useVisibleCount(
    sorted.length,
    `local|${path}|${sort}|${sortOrder}|${showHidden}`,
    80,
  );
  const visibleEntries = useMemo(() => sorted.slice(0, visibleCount), [sorted, visibleCount]);

  const entryByPath = useMemo(() => {
    const map = new Map<string, Entry>();
    for (const e of entries ?? []) map.set(e.path, e);
    return map;
  }, [entries]);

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

  const doDelete = async (paths: string[]) => {
    const ok = await confirm({
      title: `删除本机 ${paths.length} 个项目？`,
      body: "将从手机/平板内部存储永久删除，无法恢复。",
      okText: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      for (const p of paths) {
        await nativeLocalOp("DELETE", p);
      }
      toast(`已删除 ${paths.length} 个项目`, "ok");
      setSelected(null);
      void load(path);
    } catch (e) {
      toast((e as Error).message, "err");
      void load(path);
    }
  };

  const doLocalTransfer = async (mode: "MOVE" | "COPY", paths: string[], destDir: string) => {
    setLocalPicker(null);
    try {
      for (const p of paths) {
        if (mode === "MOVE" && (destDir === p || destDir.startsWith(`${p}/`))) {
          toast("不能移动到自身或其子文件夹", "err");
          return;
        }
        const name = p.split("/").pop() ?? p;
        const dest = joinPath(destDir, name);
        if (dest === p) continue;
        await nativeLocalOp(mode, p, dest);
      }
      toast(mode === "MOVE" ? "移动完成" : "复制完成", "ok");
      setSelected(null);
      void load(path);
    } catch (e) {
      toast((e as Error).message, "err");
      void load(path);
    }
  };

  const doTransferToCloud = (targetConn: Conn, remoteDestDir: string, items: Entry[], move: boolean) => {
    setCloudPicker(null);
    setSelected(null);
    const verb = move ? "移动" : "上传";
    const curPath = path;
    enqueue(`${verb} ${items.length} 项到 ${targetConn.name}`, async (onProgress, signal, conflict) => {
      const res = await transferLocalToCloud({
        entries: items,
        conn: targetConn,
        remoteDestDir,
        move,
        conflict,
        onProgress,
        signal,
      });
      if (res.added.length > 0) {
        onPatchConnIndex(targetConn.id, { added: res.added });
      }
      if (move && mountedRef.current) void load(curPath, true);
      const desc =
        res.fileCount > 0
          ? `${res.fileCount} 个文件`
          : `${res.dirCount} 个文件夹`;
      return `已${verb} ${desc}到「${targetConn.name}」${res.skippedCount ? `（跳过 ${res.skippedCount}）` : ""}`;
    });
  };

  const doZipCreate = (srcPaths: string[], rawName: string) => {
    const err = validateEntryName(rawName);
    if (err) {
      toast(err, "err");
      return;
    }
    setPrompt(null);
    setSelected(null);
    const base = rawName.trim();
    const zipName = /\.zip$/i.test(base) ? base : `${base}.zip`;
    const destZip = joinPath(path, zipName);
    const curPath = path;
    enqueue(`打包 ${zipName}`, async (onProgress) => {
      onProgress({ label: "打包 ZIP", name: zipName, idx: 1, total: 1, pct: 30 });
      await nativeZipCreateLocal(srcPaths, destZip);
      onProgress({ label: "打包 ZIP", name: zipName, idx: 1, total: 1, pct: 100 });
      if (mountedRef.current) void load(curPath, true);
      return `已打包 ${zipName}`;
    });
  };

  const doZipExtract = (entry: Entry) => {
    const stem = entry.name.replace(/\.zip$/i, "") || "unzipped";
    const destDir = joinPath(parentPath(entry.path), stem);
    const curPath = path;
    enqueue(`解压 ${entry.name}`, async (onProgress) => {
      onProgress({ label: "解压 ZIP", name: entry.name, idx: 1, total: 1, pct: 30 });
      const count = await nativeZipExtractLocal(entry.path, destDir);
      onProgress({ label: "解压 ZIP", name: entry.name, idx: 1, total: 1, pct: 100 });
      if (mountedRef.current) void load(curPath, true);
      return `已解压 ${count} 个文件到 ${stem}`;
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
      await nativeLocalOp("MOVE", entry.path, dest);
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
      await nativeLocalOp("MKCOL", joinPath(path, name.trim()));
      toast("已创建文件夹", "ok");
      void load(path);
    } catch (e) {
      toast((e as Error).message, "err");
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
    if (pullDist >= 52 && !refreshing) void load(path, true);
    pullStartYRef.current = null;
    setPullDist(0);
  };

  const selectedEntries = useMemo(() => {
    if (!selected) return [];
    return [...selected]
      .map((p) => entryByPath.get(p))
      .filter((e): e is Entry => Boolean(e));
  }, [selected, entryByPath]);

  const crumbs = path ? path.split("/") : [];
  const title = path ? (path.split("/").pop() ?? "本机存储") : "本机存储";
  const selCount = selected?.size ?? 0;
  const isPinned = pins.some((p) => p.kind === "local" && p.path === path);
  const toggleCurrentPin = () =>
    onTogglePin({
      kind: "local",
      path,
      label: path ? `本机/${path.split("/").pop()}` : "本机存储",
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
        {!selected && status.granted && (
          <div className="header-actions">
            <button
              className="icon-btn"
              aria-label={isPinned ? "取消收藏此目录" : "收藏此目录"}
              style={isPinned ? { color: "var(--md-primary)" } : undefined}
              onClick={toggleCurrentPin}
            >
              <Icon name="pin" size={20} />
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

      {!status.granted ? (
        <div className="browser-body" style={{ display: "grid", placeItems: "center", padding: 24 }}>
          <Empty
            icon="phone"
            title="需要授予本机存储访问权限"
            sub="开启「所有文件访问权限」后，即可直接浏览手机/平板内的文件，并在本机与 WebDAV 云端之间一键复制或移动文件与文件夹。"
            action={{
              label: "前往授权",
              onClick: () => nativeRequestLocalPermission(),
            }}
          />
        </div>
      ) : (
        <>
          <div className="crumbs" ref={crumbsRef}>
            <button
              className={`crumb${path === "" ? " current" : ""}`}
              onClick={() => navigate("")}
            >
              本机存储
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

          {path === "" && entries && entries.length > 0 && (
            <div className="crumbs" style={{ paddingTop: 0 }}>
              {QUICK_DIRS.filter((q) => entries.some((e) => e.dir && e.name === q.dir)).map((q) => (
                <button key={q.dir} className="crumb" onClick={() => navigate(q.dir)}>
                  {q.label}
                </button>
              ))}
            </div>
          )}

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
              <span>
                {entries ? `${entries.length} 项` : "加载中…"}
                {path === "" && status.totalBytes > 0
                  ? ` · 可用 ${formatBytes(status.freeBytes)}`
                  : ""}
              </span>
              <button onClick={() => setSheet({ kind: "sort" })}>
                <Icon name={sortOrder === "asc" ? "arrow-up" : "arrow-down"} size={15} />
                {SORT_LABEL[sort]}
              </button>
            </div>

            {entries === null && <SkeletonRows n={7} />}

            {entries !== null && error && (
              <Empty
                icon="alert"
                title="无法读取目录"
                sub={error}
                action={{ label: "重试", onClick: () => void load(path) }}
              />
            )}

            {entries !== null && !error && sorted.length === 0 && (
              <Empty title="空文件夹" sub="可点击右下角「+」新建文件夹，或从云端保存文件到此目录" />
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
                            <Thumb conn={null} entry={e} size={46} enabled={thumbs} fill local />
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
                          <Thumb conn={null} entry={e} size={42} enabled={thumbs} local />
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
                    <button
                      className="btn tonal"
                      style={{ height: 36, padding: "0 18px", fontSize: 13 }}
                      onClick={loadMore}
                    >
                      已显示 {visibleCount} / {sorted.length} · 加载更多
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          {!selected && (
            <button
              className="fab"
              aria-label="新建文件夹"
              onClick={() => setPrompt({ kind: "newFolder" })}
            >
              <Icon name="plus" size={24} strokeWidth={2.2} />
            </button>
          )}

          {selected && (
            <div className="sel-bar">
              <button
                className="sel-action"
                onClick={() => selCount && setSheet({ kind: "cloudChoice", entries: selectedEntries })}
                style={selCount ? { color: "var(--md-primary)" } : { opacity: 0.4 }}
              >
                <Icon name="cloud" size={21} />
                传到云端
              </button>
              {hasNativeZip() && (
                <button
                  className="sel-action"
                  onClick={() => {
                    if (!selCount) return;
                    const first = selectedEntries[0]?.name ?? "归档";
                    const def = selCount === 1 ? `${first.replace(/\.[^.]+$/, "") || first}.zip` : "归档.zip";
                    setPrompt({ kind: "zip", paths: [...selected], defaultName: def });
                  }}
                  style={selCount ? undefined : { opacity: 0.4 }}
                >
                  <Icon name="archive" size={21} />
                  打包 ZIP
                </button>
              )}
              <button
                className="sel-action"
                onClick={() => selCount && setLocalPicker({ mode: "MOVE", paths: [...selected] })}
                style={selCount ? undefined : { opacity: 0.4 }}
              >
                <Icon name="move" size={21} />
                移动
              </button>
              <button
                className="sel-action"
                onClick={() => selCount && setLocalPicker({ mode: "COPY", paths: [...selected] })}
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
        </>
      )}

      {sheet?.kind === "more" && (
        <ActionSheet
          title="本机目录选项"
          onClose={() => setSheet(null)}
          items={[
            { icon: "plus", label: "新建文件夹", onClick: () => { setSheet(null); setPrompt({ kind: "newFolder" }); } },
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
            {
              icon: "eye",
              label: "显示隐藏文件",
              end: (
                <span className={`switch${showHidden ? " on" : ""}`} style={{ pointerEvents: "none" }}>
                  <i />
                </span>
              ),
              onClick: () => setShowHidden((v) => !v),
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

      {sheet?.kind === "cloudChoice" && (
        <ActionSheet
          title={`传输 ${sheet.entries.length} 个项目到云端`}
          sub="任务将在后台传输中心队列执行，支持文件与整个文件夹"
          onClose={() => setSheet(null)}
          items={[
            {
              icon: "upload",
              label: "复制到云端（保留本机文件）",
              onClick: () => {
                const items = sheet.entries;
                setSheet(null);
                setCloudPicker({ move: false, entries: items });
              },
            },
            {
              icon: "cloud",
              label: "移动到云端（上传成功后删除本机源文件）",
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
              ? formatDate(sheet.entry.mtime) || "本机文件夹"
              : `${formatBytes(sheet.entry.size)}${sheet.entry.mtime ? ` · ${formatDate(sheet.entry.mtime)}` : ""}`
          }
          onClose={() => setSheet(null)}
          items={[
            ...(!sheet.entry.dir
              ? [
                  { icon: "eye", label: "预览", onClick: () => { const e = sheet.entry; setSheet(null); openPreview(e); } },
                  ...(hasNativeZip() && extOf(sheet.entry.name) === "zip"
                    ? [
                        {
                          icon: "archive",
                          label: "解压到此目录",
                          onClick: () => {
                            const e = sheet.entry;
                            setSheet(null);
                            doZipExtract(e);
                          },
                        },
                      ]
                    : []),
                  {
                    icon: "link",
                    label: "用其他应用打开",
                    onClick: () => {
                      const e = sheet.entry;
                      setSheet(null);
                      const r = nativeLocalOpenFile(e.path);
                      if (!r.ok) toast(r.error ?? "打开失败", "err");
                    },
                  },
                  {
                    icon: "share",
                    label: "分享",
                    onClick: () => {
                      const e = sheet.entry;
                      setSheet(null);
                      const r = nativeLocalShareFile(e.path);
                      if (!r.ok) toast(r.error ?? "分享失败", "err");
                    },
                  },
                ]
              : [
                  { icon: "folder", label: "打开", onClick: () => { const e = sheet.entry; setSheet(null); navigate(e.path); } },
                ]),
            {
              icon: "upload",
              label: "复制到云端…",
              onClick: () => {
                const e = sheet.entry;
                setSheet(null);
                setCloudPicker({ move: false, entries: [e] });
              },
            },
            {
              icon: "cloud",
              label: "移动到云端…",
              onClick: () => {
                const e = sheet.entry;
                setSheet(null);
                setCloudPicker({ move: true, entries: [e] });
              },
            },
            ...(hasNativeZip()
              ? [
                  {
                    icon: "archive",
                    label: "打包为 ZIP…",
                    onClick: () => {
                      const e = sheet.entry;
                      setSheet(null);
                      const stem = e.dir ? e.name : e.name.replace(/\.[^.]+$/, "") || e.name;
                      setPrompt({ kind: "zip", paths: [e.path], defaultName: `${stem}.zip` });
                    },
                  },
                ]
              : []),
            { icon: "pencil", label: "重命名", onClick: () => { const e = sheet.entry; setSheet(null); setPrompt({ kind: "rename", entry: e }); } },
            { icon: "move", label: "移动到本机其他位置…", onClick: () => { const e = sheet.entry; setSheet(null); setLocalPicker({ mode: "MOVE", paths: [e.path] }); } },
            { icon: "copy", label: "复制到本机其他位置…", onClick: () => { const e = sheet.entry; setSheet(null); setLocalPicker({ mode: "COPY", paths: [e.path] }); } },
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
          title="新建本机文件夹"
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

      {prompt?.kind === "zip" && (
        <PromptDialog
          title="打包为 ZIP 压缩包"
          initial={prompt.defaultName}
          placeholder="例如：资料归档.zip"
          okText="开始打包"
          onSubmit={(v) => doZipCreate(prompt.paths, v)}
          onClose={() => setPrompt(null)}
        />
      )}

      {localPicker && (
        <LocalFolderPicker
          title={localPicker.mode === "MOVE" ? "移动到本机…" : "复制到本机…"}
          exclude={localPicker.paths}
          onPick={(dest) => void doLocalTransfer(localPicker.mode, localPicker.paths, dest)}
          onClose={() => setLocalPicker(null)}
        />
      )}

      {cloudPicker && (
        <CloudTransferPicker
          title={cloudPicker.move ? "移动到云端…" : "复制到云端…"}
          conns={conns}
          initialConnId={activeConnId}
          confirmLabel={cloudPicker.move ? "移动到此云端文件夹" : "上传到此云端文件夹"}
          onPick={(targetConn, destDir) =>
            doTransferToCloud(targetConn, destDir, cloudPicker.entries, cloudPicker.move)
          }
          onAddConn={onAddConn}
          onClose={() => setCloudPicker(null)}
        />
      )}
    </div>
  );
}
